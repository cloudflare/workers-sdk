import { onHibernate } from "cloudflare:durable-objects";
import {
	DurableObject,
	RpcStub,
	RpcTarget,
	// @ts-expect-error -- `ServiceStub` is missing from `@cloudflare/workers-types`
	ServiceStub,
	WorkerEntrypoint,
	WorkflowEntrypoint,
} from "cloudflare:workers";
import {
	GET_EXPORT_TYPES_PATH,
	INIT_PATH,
	IS_ENTRY_WORKER_HEADER,
	IS_PARENT_ENVIRONMENT_HEADER,
	WORKER_ENTRY_PATH_HEADER,
} from "../../shared";
import { stripInternalEnv } from "./env";
import { maybeCaptureError } from "./errors";
import {
	DURABLE_OBJECT_KEYS,
	IGNORED_KEYS,
	WORKER_ENTRYPOINT_KEYS,
	WORKFLOW_ENTRYPOINT_KEYS,
} from "./keys";
import {
	getWorkerEntryExport,
	getWorkerEntryExportTypes,
} from "./module-runner";
import type { WrapperEnv } from "./env";

export { __VITE_RUNNER_OBJECT__ } from "./module-runner";

/**
 * Constructor interface for `WorkerEntrypoint` class.
 * @template T - The `env` type
 */
interface WorkerEntrypointConstructor<T = Cloudflare.Env> {
	new (
		...args: ConstructorParameters<typeof WorkerEntrypoint<T>>
	): WorkerEntrypoint<T>;
}

/**
 * Constructor interface for `DurableObject` class.
 * @template T - The `env` type
 */
interface DurableObjectConstructor<T = Cloudflare.Env> {
	new (
		...args: ConstructorParameters<typeof DurableObject<T>>
	): DurableObject<T>;
}

/**
 * Constructor interface for `WorkflowEntrypoint` class.
 * @template T - The `env` type
 */
interface WorkflowEntrypointConstructor<T = Cloudflare.Env> {
	new (
		...args: ConstructorParameters<typeof WorkflowEntrypoint<T>>
	): WorkflowEntrypoint<T>;
}

/** The path to the Worker entry file. We store it in the module scope so that it is easily accessible in error messages etc.. */
let workerEntryPath = "";
let isEntryWorker = false;

/** The property names that lead from an instance to one of its properties, e.g. `["a", "b"]` for `stub.a.b` */
type RpcPath = [string, ...string[]];

/** An RPC property and the object that it should be called on */
interface RpcProperty {
	parent: unknown;
	value: unknown;
}

/**
 * Creates a callable thenable that is used to access the properties of an RPC target.
 * It can be both awaited and invoked as a function.
 * `workerd` looks up nested properties synchronously, before the user's class has loaded, so accessing a property returns another callable thenable with a longer path.
 * @param path - The path to the property
 * @param resolve - Loads the user's class and looks up a path on its instance
 * @returns A callable thenable for the property at `path`
 */
function getRpcPropertyCallableThenable(
	path: RpcPath,
	resolve: (path: RpcPath) => Promise<RpcProperty>
): object {
	const call = async (...args: unknown[]) => {
		const { parent, value } = await resolve(path);

		if (typeof value !== "function") {
			throw new TypeError(`"${path.join(".")}" is not a function.`);
		}

		return Reflect.apply(value, parent, args);
	};
	const then: Promise<unknown>["then"] = (onFulfilled, onRejected) =>
		resolve(path)
			.then(({ value }) => value)
			.then(onFulfilled, onRejected);

	return new Proxy(call, {
		get(_target, key) {
			if (key === "then") {
				return then;
			}

			if (typeof key === "string") {
				return getRpcPropertyCallableThenable([...path, key], resolve);
			}
		},
		// `workerd` only looks up own properties on functions, so every name has to look like one
		getOwnPropertyDescriptor: () => ({ configurable: true }),
	});
}

/**
 * Retrieves an RPC property from a constructor prototype, ensuring it exists on the prototype rather than the instance to maintain RPC compatibility.
 * @param ctor - The constructor function (`WorkerEntrypoint` or `DurableObject`)
 * @param instance - The instance that getters run on
 * @param key - The property key to retrieve
 * @returns The property value from the prototype
 * @throws TypeError if the property doesn't exist on the prototype
 */
function getRpcProperty(
	ctor: WorkerEntrypointConstructor | DurableObjectConstructor,
	instance: WorkerEntrypoint | DurableObject,
	key: string
): unknown {
	const prototypeHasKey = Reflect.has(ctor.prototype, key);

	if (!prototypeHasKey) {
		const instanceHasKey = Reflect.has(instance, key);

		if (instanceHasKey) {
			throw new TypeError(
				[
					`The RPC receiver's prototype does not implement "${key}", but the receiver instance does.`,
					"Only properties and methods defined on the prototype can be accessed over RPC.",
					`Ensure properties are declared as \`get ${key}() { ... }\` instead of \`${key} = ...\`,`,
					`and methods are declared as \`${key}() { ... }\` instead of \`${key} = () => { ... }\`.`,
				].join("\n")
			);
		}

		throw new TypeError(`The RPC receiver does not implement "${key}".`);
	}

	return Reflect.get(ctor.prototype, key, instance);
}

/**
 * Looks up a path. Nested properties follow the same rules as in `workerd`, except that a `Proxy` of a stub can't be told apart from the stub.
 * @see https://github.com/cloudflare/workerd/blob/v1.20261217.1/src/workerd/api/worker-rpc.c++ (`tryGetProperty()`)
 * @param ctor - The constructor function (`WorkerEntrypoint` or `DurableObject`)
 * @param instance - The instance that the path starts from
 * @param path - The path to look up
 * @returns The property at the end of the path
 * @throws TypeError if a property in the path can't be accessed over RPC
 */
async function resolveRpcPath(
	ctor: WorkerEntrypointConstructor | DurableObjectConstructor,
	instance: WorkerEntrypoint | DurableObject,
	[name, ...rest]: RpcPath
): Promise<RpcProperty> {
	let parent: object = instance;
	let value = getRpcProperty(ctor, instance, name);
	let isInStub = false;

	if (rest.length === 0) {
		// Dev binds methods, so unlike in production a method that is read first and called later keeps its `this`
		// `.bind()` on a stub, which is callable but isn't an instance of `Function`, would be an RPC call
		if (value instanceof Function) {
			return { parent, value: value.bind(instance) };
		}

		// Dev awaits promises, so unlike in production a getter's promise of a function can be called directly
		if (typeof value === "object") {
			value = await (value as Promise<unknown> | null);
		}

		return { parent: undefined, value };
	}

	for (const key of rest) {
		const isFunction = value instanceof Function;
		const isStub = value instanceof ServiceStub || value instanceof RpcStub;
		// The properties of a stub are callable but aren't instances of `Function`
		isInStub =
			isStub || (isInStub && typeof value === "function" && !isFunction);
		const isClassInstance = isInStub || value instanceof RpcTarget;

		if (
			!isClassInstance &&
			!isFunction &&
			(value === null ||
				value === undefined ||
				Object.getPrototypeOf(value) !== Object.prototype)
		) {
			throwNotImplemented(name);
		}

		parent = value as object;
		name = key;

		// Class instances only expose the properties of their class, plain objects and functions only their own
		if (Object.hasOwn(parent, name) === isClassInstance) {
			throwNotImplemented(name);
		}

		value = Reflect.get(parent, name);

		// Missing properties and the ones that every object inherits aren't exposed
		if (isClassInstance && value === Reflect.get(Object.prototype, name)) {
			throwNotImplemented(name);
		}
	}

	return { parent, value };
}

function throwNotImplemented(name: string): never {
	throw new TypeError(
		`The RPC receiver does not implement the method "${name}".`
	);
}

/**
 * Retrieves an RPC property from a `WorkerEntrypoint` export, creating an instance and looking up the path on it.
 * @param exportName - The name of the `WorkerEntrypoint` export
 * @param path - The path to look up on the `WorkerEntrypoint` instance
 * @returns The property at the end of the path
 * @throws TypeError if the export is not a `WorkerEntrypoint` subclass
 */
async function getWorkerEntrypointRpcProperty(
	this: WorkerEntrypoint<WrapperEnv>,
	exportName: string,
	path: RpcPath
): Promise<RpcProperty> {
	const ctor = (await getWorkerEntryExport(
		workerEntryPath,
		exportName
	)) as WorkerEntrypointConstructor;
	const userEnv = stripInternalEnv(this.env);
	const expectedWorkerEntrypointMessage = `Expected "${exportName}" export of "${workerEntryPath}" to be a subclass of \`WorkerEntrypoint\` for RPC.`;

	if (typeof ctor !== "function") {
		throw new TypeError(expectedWorkerEntrypointMessage);
	}

	const instance = new ctor(this.ctx, userEnv);

	if (!(instance instanceof WorkerEntrypoint)) {
		throw new TypeError(expectedWorkerEntrypointMessage);
	}

	return resolveRpcPath(ctor, instance, path);
}

/**
 * Creates a proxy wrapper for `WorkerEntrypoint` classes that enables RPC functionality.
 * The wrapper intercepts property access and delegates to the user code, handling both direct method calls and RPC property access.
 * @param exportName - The name of the `WorkerEntrypoint` export to wrap
 * @returns A `WorkerEntrypoint` constructor that acts as a proxy to the user code
 */
export function createWorkerEntrypointWrapper(
	exportName: string
): WorkerEntrypointConstructor<WrapperEnv> {
	class Wrapper extends WorkerEntrypoint<WrapperEnv> {
		constructor(ctx: ExecutionContext, env: WrapperEnv) {
			super(ctx, env);

			return new Proxy(this, {
				get(target, key, receiver) {
					const value = Reflect.get(target, key, receiver);

					if (value !== undefined) {
						return value;
					}

					if (
						typeof key === "symbol" ||
						(IGNORED_KEYS as readonly string[]).includes(key) ||
						// The class methods are accessed to determine the type of the export.
						// We should therefore avoid proxying `DurableObject` methods on the `WorkerEntrypoint` class.
						(DURABLE_OBJECT_KEYS as readonly string[]).includes(key)
					) {
						return;
					}

					return getRpcPropertyCallableThenable([key], (path) =>
						getWorkerEntrypointRpcProperty.call(receiver, exportName, path)
					);
				},
			});
		}
	}

	for (const key of WORKER_ENTRYPOINT_KEYS) {
		Wrapper.prototype[key] = async function (arg) {
			return maybeCaptureError({ isEntryWorker, exportName, key }, async () => {
				if (key === "fetch") {
					const request = arg as Request;
					const url = new URL(request.url);

					// Initialize the module runner
					if (url.pathname === INIT_PATH) {
						const isParentEnvironmentHeader = request.headers.get(
							IS_PARENT_ENVIRONMENT_HEADER
						);

						// Only set Worker variables when initializing the parent environment
						if (isParentEnvironmentHeader === "true") {
							const workerEntryPathHeader = request.headers.get(
								WORKER_ENTRY_PATH_HEADER
							);

							if (!workerEntryPathHeader) {
								throw new Error(
									`Unexpected error: "${WORKER_ENTRY_PATH_HEADER}" header not set.`
								);
							}

							const isEntryWorkerHeader = request.headers.get(
								IS_ENTRY_WORKER_HEADER
							);

							if (!isEntryWorkerHeader) {
								throw new Error(
									`Unexpected error: "${IS_ENTRY_WORKER_HEADER}" header not set.`
								);
							}

							workerEntryPath = decodeURIComponent(workerEntryPathHeader);
							isEntryWorker = isEntryWorkerHeader === "true";
						}

						const stub = this.env.__VITE_RUNNER_OBJECT__.get("singleton");

						// Forward the request to the Durable Object to initialize the module runner and return the WebSocket
						return stub.fetch(request);
					}

					if (url.pathname === GET_EXPORT_TYPES_PATH) {
						const workerEntryExportTypes = await getWorkerEntryExportTypes();

						return Response.json(workerEntryExportTypes);
					}
				}

				const exportValue = await getWorkerEntryExport(
					workerEntryPath,
					exportName
				);
				const userEnv = stripInternalEnv(this.env);

				if (typeof exportValue === "object" && exportValue !== null) {
					// The export is an `ExportedHandler`
					const maybeFn = (exportValue as Record<string, unknown>)[key];

					if (typeof maybeFn !== "function") {
						throw new TypeError(
							`Expected "${exportName}" export of "${workerEntryPath}" to define a \`${key}()\` function.`
						);
					}

					return maybeFn.call(exportValue, arg, userEnv, this.ctx);
				} else if (typeof exportValue === "function") {
					// The export is a `WorkerEntrypoint`
					const ctor = exportValue as WorkerEntrypointConstructor;
					const instance = new ctor(this.ctx, userEnv);

					if (!(instance instanceof WorkerEntrypoint)) {
						throw new TypeError(
							`Expected "${exportName}" export of "${workerEntryPath}" to be a subclass of \`WorkerEntrypoint\`.`
						);
					}

					const maybeFn = instance[key];

					if (typeof maybeFn !== "function") {
						throw new TypeError(
							`Expected "${exportName}" export of "${workerEntryPath}" to define a \`${key}()\` method.`
						);
					}

					return (maybeFn as (arg: unknown) => unknown).call(instance, arg);
				} else {
					return new TypeError(
						`Expected "${exportName}" export of "${workerEntryPath}" to be an object or a class.`
					);
				}
			});
		};
	}

	return Wrapper;
}

/** Symbol key for storing the `DurableObject` instance */
const kInstance = Symbol("kInstance");
/** Symbol key for the instance initialization method */
const kEnsureInstance = Symbol("kEnsureInstance");

/**
 * Container for a `DurableObject` constructor and its instance.
 */
interface DurableObjectInstance {
	ctor: DurableObjectConstructor;
	instance: DurableObject;
	onHibernateHandler?: (info: DurableObjectHibernationInfo) => unknown;
}

/**
 * Extended `DurableObject` interface that includes instance management methods.
 */
interface DurableObjectWrapper extends DurableObject<WrapperEnv> {
	[kInstance]?: DurableObjectInstance;
	[kEnsureInstance](): Promise<DurableObjectInstance>;
}

/**
 * Retrieves an RPC property from a `DurableObject` export, ensuring an instance is properly initialized and looking up the path on it.
 * @param exportName - The name of the `DurableObject` export
 * @param path - The path to look up on the `DurableObject` instance
 * @returns The property at the end of the path
 * @throws TypeError if the export is not a `DurableObject` subclass
 */
async function getDurableObjectRpcProperty(
	this: DurableObjectWrapper,
	exportName: string,
	path: RpcPath
): Promise<RpcProperty> {
	const { ctor, instance } = await this[kEnsureInstance]();

	if (!(instance instanceof DurableObject)) {
		throw new TypeError(
			`Expected "${exportName}" export of "${workerEntryPath}" to be a subclass of \`DurableObject\` for RPC.`
		);
	}

	return resolveRpcPath(ctor, instance, path);
}

/**
 * Creates a proxy wrapper for `DurableObject` classes that enables RPC functionality.
 * The wrapper manages instance lifecycle and delegates method calls to the user code, handling both direct method calls and RPC property access.
 * @param exportName - The name of the `DurableObject` export to wrap
 * @returns A `DurableObject` constructor that acts as a proxy to the user code
 */
export function createDurableObjectWrapper(
	exportName: string
): DurableObjectConstructor<WrapperEnv> {
	class Wrapper
		extends DurableObject<WrapperEnv>
		implements DurableObjectWrapper
	{
		[kInstance]?: DurableObjectInstance;

		constructor(ctx: DurableObjectState, env: WrapperEnv) {
			super(ctx, env);

			return new Proxy(this, {
				get(target, key, receiver) {
					const value = Reflect.get(target, key, receiver);

					if (value !== undefined) {
						return value;
					}

					if (
						typeof key === "symbol" ||
						(IGNORED_KEYS as readonly string[]).includes(key) ||
						// The class methods are accessed to determine the type of the export.
						// We should therefore avoid proxying `WorkerEntrypoint` methods on the `DurableObject` class.
						(WORKER_ENTRYPOINT_KEYS as readonly string[]).includes(key)
					) {
						return;
					}

					return getRpcPropertyCallableThenable([key], (path) =>
						getDurableObjectRpcProperty.call(receiver, exportName, path)
					);
				},
			});
		}

		async [kEnsureInstance]() {
			const ctor = (await getWorkerEntryExport(
				workerEntryPath,
				exportName
			)) as DurableObjectConstructor;

			// A class with no base class is a valid Durable Object, but another entrypoint isn't
			if (
				typeof ctor !== "function" ||
				ctor.prototype instanceof WorkerEntrypoint ||
				ctor.prototype instanceof WorkflowEntrypoint
			) {
				throw new TypeError(
					`Expected "${exportName}" export of "${workerEntryPath}" to be a subclass of \`DurableObject\`.`
				);
			}

			// We reuse the same instance unless the constructor changes
			if (!this[kInstance] || this[kInstance].ctor !== ctor) {
				const userEnv = stripInternalEnv(this.env);
				const instance = new ctor(this.ctx, userEnv);
				// Capture `[onHibernate]` once right after construction to mirror
				// `workerd`'s `readOnHibernateHandler()` semantics (later mutations
				// to the instance property do not take effect, and a throwing lookup
				// is logged without failing construction).
				let onHibernateHandler:
					| ((info: DurableObjectHibernationInfo) => unknown)
					| undefined;
				if (typeof onHibernate === "symbol") {
					try {
						const maybeOnHibernate = (
							instance as unknown as Record<symbol, unknown>
						)[onHibernate];
						if (typeof maybeOnHibernate === "function") {
							onHibernateHandler = maybeOnHibernate as (
								info: DurableObjectHibernationInfo
							) => unknown;
						}
					} catch (error) {
						console.error(error);
					}
				}

				this[kInstance] = { ctor, instance, onHibernateHandler };

				// Wait for `blockConcurrencyWhile()`s in the constructor to complete
				await this.ctx.blockConcurrencyWhile(async () => {});
			}

			return this[kInstance];
		}
	}

	for (const key of DURABLE_OBJECT_KEYS) {
		Wrapper.prototype[key] = async function (...args: unknown[]) {
			const { instance } = await this[kEnsureInstance]();
			const maybeFn = instance[key];

			if (typeof maybeFn !== "function") {
				throw new TypeError(
					`Expected "${exportName}" export of "${workerEntryPath}" to define a \`${key}()\` function.`
				);
			}

			// eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic method assignment in a loop can't satisfy the intersection of all method signatures
			return (maybeFn as (...args: unknown[]) => any).apply(instance, args);
		};
	}

	// Forward `onHibernate` without calling `[kEnsureInstance]()`, since the
	// runtime only invokes it on an already-constructed Durable Object during
	// idle eviction. `workerd` reads `[onHibernate]` synchronously right after
	// constructing `Wrapper` (before Vite lazily imports the user class), so the
	// wrapper registers this method up front. Because `workerd` always sees a
	// handler when `onHibernate` is a symbol, hookless Durable Objects still go
	// through the runtime's `onHibernate` event dispatch and storage flush path
	// on eviction, and only the JavaScript callback here is a no-op. Guard with
	// `typeof` because `onHibernate` is `undefined` at runtime unless the
	// `experimental` compatibility flag is enabled.
	if (typeof onHibernate === "symbol") {
		(Wrapper.prototype as unknown as Record<symbol, unknown>)[onHibernate] =
			function (
				this: DurableObjectWrapper,
				info: DurableObjectHibernationInfo
			) {
				const entry = this[kInstance];
				if (entry?.onHibernateHandler !== undefined) {
					return Reflect.apply(entry.onHibernateHandler, entry.instance, [
						info,
					]);
				}
			};
	}

	return Wrapper;
}

/**
 * Creates a proxy wrapper for `WorkflowEntrypoint` classes.
 * The wrapper delegates method calls to the user code.
 * @param exportName - The name of the `WorkflowEntrypoint` export to wrap
 * @returns A `WorkflowEntrypoint` constructor that acts as a proxy to the user code
 */
export function createWorkflowEntrypointWrapper(
	exportName: string
): WorkflowEntrypointConstructor<WrapperEnv> {
	class Wrapper extends WorkflowEntrypoint<WrapperEnv> {}

	for (const key of WORKFLOW_ENTRYPOINT_KEYS) {
		Wrapper.prototype[key] = async function (...args: unknown[]) {
			const ctor = (await getWorkerEntryExport(
				workerEntryPath,
				exportName
			)) as WorkflowEntrypointConstructor;
			const userEnv = stripInternalEnv(this.env);
			// A Durable Object's constructor throws when given a Workflow's context
			const instance =
				!(ctor.prototype instanceof DurableObject) &&
				new ctor(this.ctx, userEnv);

			if (!(instance instanceof WorkflowEntrypoint)) {
				throw new TypeError(
					`Expected "${exportName}" export of "${workerEntryPath}" to be a subclass of \`WorkflowEntrypoint\`.`
				);
			}

			const maybeFn = instance[key];

			if (typeof maybeFn !== "function") {
				throw new TypeError(
					`Expected "${exportName}" export of "${workerEntryPath}" to define a \`${key}()\` function.`
				);
			}

			return (maybeFn as (...args: unknown[]) => unknown).apply(instance, args);
		};
	}

	return Wrapper;
}
