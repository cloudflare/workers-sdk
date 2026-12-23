import assert from "node:assert";
import { onHibernate } from "cloudflare:durable-objects";
import {
	DurableObject as DurableObjectClass,
	env as runtimeEnv,
	RpcStub,
	RpcTarget,
	WorkerEntrypoint,
	WorkflowEntrypoint,
} from "cloudflare:workers";
import { maybeHandleRunRequest, runInRunnerObject } from "./durable-objects";
import { getResolvedMainPath } from "./env";
import { patchAndRunWithHandlerContext } from "./patch-ctx";
import { createProxyPrototypeClass } from "./proxy-prototype";

// =============================================================================
// Common Entrypoint Helpers
// =============================================================================

/**
 * Internal method for importing a module using Vite's transformation and
 * execution pipeline. Can be called from any I/O context, and will ensure the
 * request is run from within the `__VITEST_POOL_WORKERS_RUNNER_DURABLE_OBJECT__`.
 */
async function importModule(
	specifier: string
): Promise<Record<string, unknown>> {
	/**
	 * We need to run this import inside the Runner Object, or we get errors like:
	 *  - The Workers runtime canceled this request because it detected that your Worker's code had hung and would never generate a response. Refer to: https://developers.cloudflare.com/workers/observability/errors/
	 *  - Cannot perform I/O on behalf of a different Durable Object. I/O objects (such as streams, request/response bodies, and others) created in the context of one Durable Object cannot be accessed from a different Durable Object in the same isolate. This is a limitation of Cloudflare Workers which allows us to improve overall performance.
	 */
	return runInRunnerObject(() => {
		return __vitest_mocker__.moduleRunner.import(specifier);
	});
}

/**
 * Only properties and methods declared on the prototype can be accessed over
 * RPC. This function throws a helpful error message if a property isn't
 * defined. Note we need to distinguish between a property that returns
 * `undefined` and something not being defined at all.
 */
function assertRPCPropertyAccessible(
	ctor: WorkerEntrypointConstructor | DurableObjectConstructor,
	instance:
		| WorkerEntrypoint<Record<string, unknown> | Cloudflare.Env>
		| DurableObjectClass<Record<string, unknown> | Cloudflare.Env>,
	key: string
): void {
	const prototypeHasKey = Reflect.has(ctor.prototype, key);
	if (!prototypeHasKey) {
		const quotedKey = JSON.stringify(key);
		const instanceHasKey = Reflect.has(instance, key);
		let message = "";
		if (instanceHasKey) {
			message = [
				`The RPC receiver's prototype does not implement ${quotedKey}, but the receiver instance does.`,
				"Only properties and methods defined on the prototype can be accessed over RPC.",
				`Ensure properties are declared like \`get ${key}() { ... }\` instead of \`${key} = ...\`,`,
				`and methods are declared like \`${key}() { ... }\` instead of \`${key} = () => { ... }\`.`,
			].join("\n");
		} else {
			message = `The RPC receiver does not implement ${quotedKey}.`;
		}
		throw new TypeError(message);
	}
}

function getRPCProperty(
	ctor: WorkerEntrypointConstructor | DurableObjectConstructor,
	instance:
		| WorkerEntrypoint<Record<string, unknown> | Cloudflare.Env>
		| DurableObjectClass<Record<string, unknown> | Cloudflare.Env>,
	key: string
): unknown {
	assertRPCPropertyAccessible(ctor, instance, key);
	// `receiver` is the value of `this` provided if a getter is encountered
	return Reflect.get(/* target */ ctor.prototype, key, /* receiver */ instance);
}

/**
 * A property of a user's class that is ready to be read. Loading the class is
 * async, but `read()` is sync so a queued call can run the getter and start the
 * method in one step, after the calls sent before it.
 */
type RPCProperty = {
	instance: object;
	read(): unknown;
	/** Runs user code with the handler context it expects */
	run<T>(callback: () => T): T;
};

type InvocationQueueOwner =
	| WorkerEntrypoint<Cloudflare.Env>
	| DurableObjectClass<Cloudflare.Env>
	| WorkflowEntrypoint<Cloudflare.Env>;

/**
 * When calling RPC methods dynamically, we don't know whether the `property`
 * returned from `getSELFRPCProperty()` or `getDurableObjectRPCProperty()` below
 * is just a property or a method. If we just returned `property`, but the
 * client tried to call it as a method, `workerd` would throw an "x is not a
 * function" error.
 *
 * Instead, we return a *callable, custom thenable*. This behaves like a
 * function and a `Promise`! If `workerd` calls it, we'll wait for the promise
 * to resolve then forward the call. Otherwise, this just appears like a regular
 * async property. Note all client calls are async, so converting sync
 * properties and methods to async is fine here.
 *
 * Unfortunately, wrapping `property` with a `Proxy` and an `apply()` trap gives
 * `TypeError: Method Promise.prototype.then called on incompatible receiver #<Promise>`. :(
 */
function getRPCPropertyCallableThenable(
	path: string[],
	property: Promise<RPCProperty>,
	queueOwner: InvocationQueueOwner
) {
	const fn = async function (...args: unknown[]) {
		return enqueueInvocation(queueOwner, async (release) => {
			try {
				const loaded = await property;
				// Call synchronously so the method starts before the queue is released.
				return loaded.run(() => {
					const { parent, member } = resolveRPCPath(loaded, path);
					if (typeof member !== "function") {
						throw new TypeError(
							`${JSON.stringify(path.join("."))} is not a function.`
						);
					}
					return Reflect.apply(member, parent, args);
				});
			} finally {
				release();
			}
		});
	} as Promise<unknown> & ((...args: unknown[]) => Promise<unknown>);
	// A probe of a property must not start a call or create a rejected promise.
	const read = () =>
		property.then((loaded) => {
			const { parent, member } = loaded.run(() => resolveRPCPath(loaded, path));
			if (
				path.length > 1 ||
				typeof member !== "function" ||
				isNativeRPCStub(member)
			) {
				return member;
			}
			// Keep `this` and the handler context when a method is read, then called.
			return (...args: unknown[]) =>
				loaded.run(() => Reflect.apply(member, parent, args));
		});
	fn.then = (onFulfilled, onRejected) => read().then(onFulfilled, onRejected);
	fn.catch = (onRejected) => read().catch(onRejected);
	fn.finally = (onFinally) => read().finally(onFinally);
	// `workerd` rejects own properties of an `RpcTarget`, which would hide members
	// with these names.
	Reflect.deleteProperty(fn, "name");
	Reflect.deleteProperty(fn, "length");

	return new Proxy(fn, {
		// Let workerd traverse `stub.a.b` before the getter for `a` resolves.
		getPrototypeOf: () => RpcTarget.prototype,
		get(target, prop) {
			if (
				typeof prop === "symbol" ||
				["then", "catch", "finally"].includes(prop)
			) {
				return Reflect.get(target, prop);
			}
			return getRPCPropertyCallableThenable(
				[...path, prop],
				property,
				queueOwner
			);
		},
	});
}

/**
 * Resolve a path like `items.list` on the user's instance, following the lookup
 * rules of `workerd`'s Workers RPC implementation.
 *
 * @param property The property the path starts with
 * @param path The names of that property and the members accessed after it
 * @returns The resolved member and the receiver to call it with
 */
function resolveRPCPath(
	{ instance, read }: RPCProperty,
	path: string[]
): { parent: unknown; member: unknown } {
	let parent: unknown = instance;
	let member = read();
	let remote = false;
	for (let i = 1; i < path.length; i++) {
		// Past a stub or service binding, workerd performs member lookup and forwarding itself.
		remote ||= isNativeRPCStub(member);
		parent = member;
		member = remote
			? Reflect.get(member as object, path[i])
			: getLocalRPCMember(member, path[i], path[i - 1]);
	}
	return { parent, member };
}

function isNativeRPCStub(value: unknown): boolean {
	// Service bindings and Durable Object stubs are `Fetcher`s, which isn't a global.
	const fetcherPrototype: object = Object.getPrototypeOf(
		(runtimeEnv as Cloudflare.Env).__VITEST_POOL_WORKERS_LOOPBACK_SERVICE
	);
	return (
		Object.prototype.isPrototypeOf.call(fetcherPrototype, value as object) ||
		value instanceof RpcStub
	);
}

function getLocalRPCMember(
	parent: unknown,
	key: string,
	parentKey: string
): unknown {
	let missingKey = key;
	if (
		typeof parent === "object" &&
		parent !== null &&
		Object.getPrototypeOf(parent) === Object.prototype
	) {
		if (Object.hasOwn(parent, key)) {
			return Reflect.get(parent, key);
		}
	} else if (parent instanceof RpcTarget) {
		if (!Object.hasOwn(parent, key)) {
			const value: unknown = Reflect.get(parent, key);
			if (value !== Reflect.get(Object.prototype, key)) {
				return value;
			}
		}
	} else if (typeof parent === "function") {
		if (Object.hasOwn(parent, key)) {
			return Reflect.get(parent, key);
		}
	} else {
		// Like `workerd`, blame the value that can't be traversed.
		missingKey = parentKey;
	}
	throw new TypeError(
		`The RPC receiver does not implement the method ${JSON.stringify(missingKey)}.`
	);
}

const invocationQueues = new WeakMap<InvocationQueueOwner, Promise<void>>();

/**
 * Preserve the order in which async wrapper invocations begin executing.
 *
 * Resolving a property like `stub.method`, or ensuring a Durable Object handler
 * instance, may need to import user modules or instantiate wrapper objects. If
 * several calls are fired synchronously, those async steps can otherwise
 * complete out of order before the actual user code is invoked. The queue is
 * released as soon as invocation starts, so async completions can still run
 * concurrently.
 */
async function enqueueInvocation<T>(
	owner: InvocationQueueOwner,
	callback: (release: () => void) => Promise<T>
): Promise<T> {
	const previous = invocationQueues.get(owner) ?? Promise.resolve();
	let releaseStarted: (() => void) | undefined;
	const started = new Promise<void>((resolve) => {
		releaseStarted = resolve;
	});
	const release = () => {
		const releaseStartedFn = releaseStarted;
		if (releaseStartedFn !== undefined) {
			releaseStartedFn();
		}
	};
	const result = previous.catch(() => {}).then(() => callback(release));
	invocationQueues.set(owner, started);
	return result;
}

/**
 * `ctx` and `env` are defined as `protected` within `WorkerEntrypoint` and
 * `DurableObjectClass`. Usually this isn't a problem, as `protected` members
 * can be accessed from subclasses defined with `class extends` keywords.
 * Unfortunately, we have to define our classes with a `Proxy` prototype to
 * support forwarding RPC. This prevents us accessing `protected` members.
 * Instead, we define this function to extract these members, and provide type
 * safety for callers.
 */
function getEntrypointState(instance: WorkerEntrypoint<Cloudflare.Env>): {
	ctx: ExecutionContext;
	env: Cloudflare.Env;
};
function getEntrypointState(instance: DurableObjectClass<Cloudflare.Env>): {
	ctx: DurableObjectState;
	env: Cloudflare.Env;
};
function getEntrypointState(
	instance:
		| WorkerEntrypoint<Cloudflare.Env>
		| DurableObjectClass<Cloudflare.Env>
) {
	return instance as unknown as {
		ctx: ExecutionContext | DurableObjectState;
		env: Cloudflare.Env;
	};
}

const WORKER_ENTRYPOINT_KEYS = [
	"connect",
	"tailStream",
	"fetch",
	"tail",
	"trace",
	"scheduled",
	"queue",
	"test",
	"email",
] as const;
const DURABLE_OBJECT_KEYS = [
	"connect",
	"fetch",
	"alarm",
	"webSocketMessage",
	"webSocketClose",
	"webSocketError",
] as const;
// Handlers `workerd` treats as optional: when a Durable Object doesn't define
// one, the corresponding event is silently dropped. We can't leave them off the
// wrapper's prototype to get that behaviour for free — the prototype is built
// before user code is loaded, so `workerd` always sees a handler and always
// dispatches. The no-op has to be reproduced here instead.
//
// `alarm()` deliberately isn't in this set: `workerd` rejects `setAlarm()` up
// front on a class with no `alarm()` handler, so a missing one is a real error.
const OPTIONAL_DURABLE_OBJECT_KEYS: ReadonlySet<
	(typeof DURABLE_OBJECT_KEYS)[number]
> = new Set(["webSocketMessage", "webSocketClose", "webSocketError"] as const);

// This type will grab the keys from T and remove "branded" keys
type UnbrandedKeys<T> = Exclude<keyof T, `__${string}_BRAND`>;

// Check that we've included all possible keys
// noinspection JSUnusedLocalSymbols
const _workerEntrypointExhaustive: (typeof WORKER_ENTRYPOINT_KEYS)[number] =
	undefined as unknown as UnbrandedKeys<WorkerEntrypoint<Cloudflare.Env>>;
// noinspection JSUnusedLocalSymbols
const _durableObjectExhaustive: (typeof DURABLE_OBJECT_KEYS)[number] =
	undefined as unknown as UnbrandedKeys<DurableObjectClass<Cloudflare.Env>>;

// =============================================================================
// `WorkerEntrypoint` wrappers
// =============================================================================

// `WorkerEntrypoint` is `abstract`, so we need to cast before constructing
type WorkerEntrypointConstructor = {
	new (
		...args: ConstructorParameters<typeof WorkerEntrypoint>
	): WorkerEntrypoint;
};

/**
 * Get the export to use for `entrypoint`. This is used for the `SELF` service
 * binding in `cloudflare:test`, which sets `entrypoint` to "default".
 * This requires importing the `main` module with Vite.
 */
async function getWorkerEntrypointExport(
	env: Cloudflare.Env,
	entrypoint: string
): Promise<{ mainPath: string; entrypointValue: unknown }> {
	const mainPath = getResolvedMainPath("service");
	const mainModule = await importModule(mainPath);
	const entrypointValue =
		typeof mainModule === "object" &&
		mainModule !== null &&
		entrypoint in mainModule &&
		mainModule[entrypoint];
	if (!entrypointValue) {
		const message =
			`${mainPath} does not export a ${entrypoint} entrypoint. \`@cloudflare/vitest-plugin\` does not support service workers or named entrypoints for \`SELF\`.\n` +
			"If you're using service workers, please migrate to the modules format: https://developers.cloudflare.com/workers/reference/migrate-to-module-workers/";
		throw new TypeError(message);
	}
	return { mainPath, entrypointValue };
}

/**
 * Get a property named `key` from the user's `WorkerEntrypoint`. `wrapper` here
 * is an instance of a `WorkerEntrypoint` wrapper (i.e. the return value of
 * `createWorkerEntrypointWrapper()`). This requires importing the `main` module
 * with Vite, so will always return a `Promise.`
 */
async function getWorkerEntrypointRPCProperty(
	wrapper: WorkerEntrypoint<Cloudflare.Env>,
	entrypoint: string,
	key: string
): Promise<RPCProperty> {
	const { ctx } = getEntrypointState(wrapper);
	const { mainPath, entrypointValue } = await getWorkerEntrypointExport(
		runtimeEnv as Cloudflare.Env,
		entrypoint
	);
	// Ensure constructor and properties execute with ctx `AsyncLocalStorage` set
	return patchAndRunWithHandlerContext(ctx, () => {
		// Use the dynamic env from `cloudflare:workers` to respect `withEnv()`
		const env = runtimeEnv as Cloudflare.Env;
		const expectedWorkerEntrypointMessage = `Expected ${entrypoint} export of ${mainPath} to be a subclass of \`WorkerEntrypoint\` for RPC`;
		if (typeof entrypointValue !== "function") {
			throw new TypeError(expectedWorkerEntrypointMessage);
		}
		const ctor = entrypointValue as WorkerEntrypointConstructor;
		const instance = new ctor(ctx, env);
		// noinspection SuspiciousTypeOfGuard
		if (!(instance instanceof WorkerEntrypoint)) {
			throw new TypeError(expectedWorkerEntrypointMessage);
		}

		return {
			instance,
			read: () => getRPCProperty(ctor, instance, key),
			run: (callback) => patchAndRunWithHandlerContext(ctx, callback),
		};
	});
}

export function createWorkerEntrypointWrapper(
	entrypoint: string
): typeof WorkerEntrypoint {
	const Wrapper = createProxyPrototypeClass(
		WorkerEntrypoint,
		function (this: WorkerEntrypoint<Cloudflare.Env>, key) {
			// All `ExportedHandler` keys are reserved and cannot be called over RPC
			if ((DURABLE_OBJECT_KEYS as readonly string[]).includes(key)) {
				return;
			}

			const property = getWorkerEntrypointRPCProperty(this, entrypoint, key);
			return getRPCPropertyCallableThenable([key], property, this);
		}
	);

	// Add prototype methods for all default handlers
	for (const key of WORKER_ENTRYPOINT_KEYS) {
		Wrapper.prototype[key] = async function (
			this: WorkerEntrypoint<Cloudflare.Env>,
			thing: unknown
		) {
			const { mainPath, entrypointValue } = await getWorkerEntrypointExport(
				this.env,
				entrypoint
			);

			return patchAndRunWithHandlerContext(this.ctx, () => {
				if (typeof entrypointValue === "object" && entrypointValue !== null) {
					// Assuming the user has defined an `ExportedHandler`
					const maybeFn = (entrypointValue as Record<string, unknown>)[key];
					if (typeof maybeFn === "function") {
						return maybeFn.call(entrypointValue, thing, runtimeEnv, this.ctx);
					} else {
						const message = `Expected ${entrypoint} export of ${mainPath} to define a \`${key}()\` function`;
						throw new TypeError(message);
					}
				} else if (typeof entrypointValue === "function") {
					// Assuming the user has defined a `WorkerEntrypoint` subclass
					const ctor = entrypointValue as WorkerEntrypointConstructor;
					const instance = new ctor(this.ctx, runtimeEnv);
					// noinspection SuspiciousTypeOfGuard
					if (!(instance instanceof WorkerEntrypoint)) {
						const message = `Expected ${entrypoint} export of ${mainPath} to be a subclass of \`WorkerEntrypoint\``;
						throw new TypeError(message);
					}
					const maybeFn = instance[key];
					if (typeof maybeFn === "function") {
						return (maybeFn as (arg: unknown) => unknown).call(instance, thing);
					} else {
						const message = `Expected ${entrypoint} export of ${mainPath} to define a \`${key}()\` method`;
						throw new TypeError(message);
					}
				} else {
					// Assuming the user has messed up
					const message = `Expected ${entrypoint} export of ${mainPath} to be an object or a class, got ${entrypointValue}`;
					throw new TypeError(message);
				}
			});
		};
	}
	return Wrapper;
}

// =============================================================================
// `DurableObject` wrappers
// =============================================================================

type DurableObjectConstructor = {
	new (
		...args: ConstructorParameters<typeof DurableObjectClass>
	): DurableObject | DurableObjectClass;
};

type OnHibernateHandler = (
	info: DurableObjectHibernationInfo
) => void | Promise<void>;

const kInstanceConstructor = Symbol("kInstanceConstructor");
const kInstance = Symbol("kInstance");
const kOnHibernateHandler = Symbol("kOnHibernateHandler");
const kEnsureInstance = Symbol("kEnsureInstance");
type DurableObjectWrapperExtraPrototype = {
	[kInstanceConstructor]: DurableObjectConstructor;
	[kInstance]:
		| DurableObject
		| DurableObjectClass<Record<string, unknown> | Cloudflare.Env>;
	[kOnHibernateHandler]?: OnHibernateHandler;
	[kEnsureInstance](): Promise<{
		mainPath: string;
		instanceCtor: DurableObjectConstructor;
		instance:
			| DurableObject
			| DurableObjectClass<Record<string, unknown> | Cloudflare.Env>;
	}>;
	[onHibernate]?(info: DurableObjectHibernationInfo): void | Promise<void>;
};
type DurableObjectWrapper = DurableObjectClass<Cloudflare.Env> &
	DurableObjectWrapperExtraPrototype;

async function getDurableObjectRPCProperty(
	wrapper: DurableObjectWrapper,
	className: string,
	key: string
): Promise<RPCProperty> {
	const { mainPath, instanceCtor, instance } = await wrapper[kEnsureInstance]();
	if (!(instance instanceof DurableObjectClass)) {
		const message = `Expected ${className} exported by ${mainPath} be a subclass of \`DurableObject\` for RPC`;
		throw new TypeError(message);
	}
	assertRPCPropertyAccessible(instanceCtor, instance, key);
	// `workerd` rejects constructor-assigned overrides of RPC methods, but a
	// constructor may return a Proxy that wraps a method from its prototype.
	if (Object.hasOwn(instance, key)) {
		throw new TypeError(
			`The RPC receiver does not implement the method ${JSON.stringify(key)}.`
		);
	}
	return {
		instance,
		read: () => Reflect.get(instance, key, instance),
		run: (callback) => callback(),
	};
}

export function createDurableObjectWrapper(
	className: string
): typeof DurableObjectClass {
	const Wrapper = createProxyPrototypeClass<
		typeof DurableObjectClass,
		DurableObjectWrapperExtraPrototype
	>(DurableObjectClass, function (this: DurableObjectWrapper, key) {
		// All `ExportedHandler` keys are reserved and cannot be called over RPC
		if ((WORKER_ENTRYPOINT_KEYS as readonly string[]).includes(key)) {
			return;
		}

		const property = getDurableObjectRPCProperty(this, className, key);
		return getRPCPropertyCallableThenable([key], property, this);
	});

	Wrapper.prototype[kEnsureInstance] = async function (
		this: DurableObjectWrapper
	) {
		const { ctx, env } = getEntrypointState(this);
		const mainPath = getResolvedMainPath("Durable Object");
		// `ensureInstance()` may be called multiple times concurrently.
		// We're assuming `importModule()` will only import the module once.
		const mainModule = await importModule(mainPath);
		const constructor = mainModule[className];
		if (typeof constructor !== "function") {
			throw new TypeError(
				`${mainPath} does not export a ${className} Durable Object`
			);
		}
		this[kInstanceConstructor] ??= constructor as DurableObjectConstructor;
		if (this[kInstanceConstructor] !== constructor) {
			// This would be if the module was invalidated
			// (i.e. source file changed), then the Durable Object was `fetch()`ed
			// again. We reset all Durable Object instances between each test, so it's
			// unlikely multiple constructors would be used by the same instance,
			// unless the user did something funky with Durable Objects outside tests.
			await ctx.blockConcurrencyWhile<never>(() => {
				// Throw inside `blockConcurrencyWhile()` to abort this object
				throw new Error(
					`${mainPath} changed, invalidating this Durable Object. ` +
						"Please retry the `DurableObjectStub#fetch()` call."
				);
			});
			assert.fail("Unreachable");
		}
		if (this[kInstance] === undefined) {
			const instance = new this[kInstanceConstructor](ctx, env);
			this[kInstance] = instance;
			if (typeof onHibernate === "symbol") {
				try {
					const maybeHandler = (
						instance as unknown as Record<PropertyKey, unknown>
					)[onHibernate];
					if (typeof maybeHandler === "function") {
						this[kOnHibernateHandler] = maybeHandler as OnHibernateHandler;
					}
				} catch (error) {
					console.error(error);
				}
			}
			// Wait for any `blockConcurrencyWhile()`s in the constructor to complete
			await ctx.blockConcurrencyWhile(async () => {});
		}
		return {
			mainPath,
			instanceCtor: this[kInstanceConstructor],
			instance: this[kInstance],
		};
	};

	// Add prototype method for `fetch` handler to handle `runInDurableObject()`s
	Wrapper.prototype.fetch = async function (
		this: DurableObjectWrapper,
		request: Request
	) {
		const { ctx } = getEntrypointState(this);

		// Make sure we've initialised user code
		const { mainPath, instance } = await this[kEnsureInstance]();

		// If this is an internal Durable Object action, handle it...
		const response = await maybeHandleRunRequest(request, instance, ctx);
		if (response !== undefined) {
			return response;
		}

		// Otherwise, pass through to the user code
		if (instance.fetch === undefined) {
			const message = `${className} exported by ${mainPath} does not define a \`fetch()\` method`;
			throw new TypeError(message);
		}
		return instance.fetch(request);
	};

	// Add prototype methods for all other default handlers
	for (const key of DURABLE_OBJECT_KEYS) {
		if (key === "fetch") {
			continue;
		} // `fetch()` has special handling above
		Wrapper.prototype[key] = async function (
			this: DurableObjectWrapper,
			...args: unknown[]
		) {
			return enqueueInvocation(this, async (release) => {
				try {
					const { mainPath, instance } = await this[kEnsureInstance]();
					const maybeFn = instance[key];
					if (typeof maybeFn === "function") {
						return (maybeFn as (...a: unknown[]) => void).apply(instance, args);
					} else if (OPTIONAL_DURABLE_OBJECT_KEYS.has(key)) {
						return;
					} else {
						const message = `${className} exported by ${mainPath} does not define a \`${key}()\` method`;
						throw new TypeError(message);
					}
				} finally {
					release();
				}
			});
		};
	}

	// Forward `onHibernate` without calling `kEnsureInstance()`, since the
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
		Wrapper.prototype[onHibernate] = function (
			this: DurableObjectWrapper,
			info: DurableObjectHibernationInfo
		) {
			const instance = this[kInstance];
			const handler = this[kOnHibernateHandler];
			if (instance !== undefined && handler !== undefined) {
				return Reflect.apply(handler, instance, [info]);
			}
		};
	}

	return Wrapper;
}

// =============================================================================
// `WorkflowEntrypoint` wrappers
// =============================================================================

type WorkflowEntrypointConstructor = {
	new (
		...args: ConstructorParameters<typeof WorkflowEntrypoint>
	): WorkflowEntrypoint;
};

export function createWorkflowEntrypointWrapper(entrypoint: string) {
	const Wrapper = createProxyPrototypeClass(
		WorkflowEntrypoint,
		function (this: WorkflowEntrypoint<Cloudflare.Env>, key) {
			// only Workflow `run` should be exposed over RPC
			if (!["run"].includes(key)) {
				return;
			}

			const property = getWorkerEntrypointRPCProperty(
				this as unknown as WorkerEntrypoint<Cloudflare.Env>,
				entrypoint,
				key
			);
			return getRPCPropertyCallableThenable([key], property, this);
		}
	);

	Wrapper.prototype.run = async function (
		this: WorkflowEntrypoint<Cloudflare.Env>,
		...args
	) {
		const { mainPath, entrypointValue } = await getWorkerEntrypointExport(
			runtimeEnv,
			entrypoint
		);
		// workflow entrypoint value should always be a constructor
		if (typeof entrypointValue === "function") {
			// Assuming the user has defined a `WorkflowEntrypoint` subclass
			const ctor = entrypointValue as WorkflowEntrypointConstructor;
			const instance = new ctor(this.ctx, runtimeEnv);
			// noinspection SuspiciousTypeOfGuard
			if (!(instance instanceof WorkflowEntrypoint)) {
				const message = `Expected ${entrypoint} export of ${mainPath} to be a subclass of \`WorkflowEntrypoint\``;
				throw new TypeError(message);
			}
			const maybeFn = instance["run"];
			if (typeof maybeFn === "function") {
				return patchAndRunWithHandlerContext(this.ctx, () =>
					maybeFn.call(instance, ...args)
				);
			} else {
				const message = `Expected ${entrypoint} export of ${mainPath} to define a \`run()\` method, but got ${typeof maybeFn}`;
				throw new TypeError(message);
			}
		} else {
			// Assuming the user has messed up
			const message = `Expected ${entrypoint} export of ${mainPath} to be a subclass of \`WorkflowEntrypoint\`, but got ${entrypointValue}`;
			throw new TypeError(message);
		}
	};

	return Wrapper;
}
