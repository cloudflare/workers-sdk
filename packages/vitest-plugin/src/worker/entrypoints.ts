import assert from "node:assert";
import { types } from "node:util";
import { onHibernate } from "cloudflare:durable-objects";
import * as cloudflareWorkers from "cloudflare:workers";
import {
	DurableObject as DurableObjectClass,
	env as runtimeEnv,
	RpcTarget,
	WorkerEntrypoint,
	WorkflowEntrypoint,
} from "cloudflare:workers";
import { maybeHandleRunRequest, runInRunnerObject } from "./durable-objects";
import { getResolvedMainPath } from "./env";
import { patchAndRunWithHandlerContext } from "./patch-ctx";
import { createProxyPrototypeClass } from "./proxy-prototype";

// `@cloudflare/workers-types` doesn't declare all of these classes as values yet
const { RpcPromise, RpcProperty, RpcStub, ServiceStub } =
	cloudflareWorkers as unknown as Record<
		"RpcPromise" | "RpcProperty" | "RpcStub" | "ServiceStub",
		abstract new () => object
	>;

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
 * RPC. `workerd` reports anything else as not implemented. This function throws
 * a more helpful error message if the instance does have the property.
 */
function assertRPCPropertyNotInstanceOnly(
	ctor: WorkerEntrypointConstructor | DurableObjectConstructor,
	instance: object,
	key: string
): void {
	if (!Reflect.has(ctor.prototype, key) && Object.hasOwn(instance, key)) {
		throw new TypeError(
			[
				`The RPC receiver's prototype does not implement ${JSON.stringify(key)}, but the receiver instance does.`,
				"Only properties and methods defined on the prototype can be accessed over RPC.",
				`Ensure properties are declared like \`get ${key}() { ... }\` instead of \`${key} = ...\`,`,
				`and methods are declared like \`${key}() { ... }\` instead of \`${key} = () => { ... }\`.`,
			].join("\n")
		);
	}
}

/** An instance of a user's class, once the class has been loaded. */
type RPCReceiver = {
	instance: object;
	/** Runs user code with the handler context it expects */
	run<T>(callback: () => T): T;
};

type InvocationQueueOwner =
	| WorkerEntrypoint<Cloudflare.Env>
	| DurableObjectClass<Cloudflare.Env>
	| WorkflowEntrypoint<Cloudflare.Env>;

/**
 * `workerd` looks up RPC paths like `stub.items.list` synchronously, but we have
 * to load the user's class with Vite first, which is async. Until then, we don't
 * know whether a member is a property or a method, or which members it has.
 *
 * Instead, we return a *callable, custom thenable* that records the path. This
 * behaves like a function, a `Promise` and an `RpcTarget`! If `workerd` calls or
 * awaits it, we wait for the receiver, then resolve the path on it. Note all
 * client calls are async, so converting sync properties and methods to async is
 * fine here.
 */
function getRPCPropertyCallableThenable(
	path: string[],
	receiver: Promise<RPCReceiver>,
	queueOwner: InvocationQueueOwner
) {
	// `workerd` can reject the rest of the path without using this, in which case
	// nothing else handles an error from loading the receiver.
	receiver.catch(() => {});

	// Getters and methods run in the same queued step, so they see the effects of
	// the operations sent before them.
	const enqueue = (use: (resolved: ResolvedRPCPath) => unknown) =>
		enqueueInvocation(queueOwner, async (release) => {
			let result: unknown;
			try {
				const { instance, run } = await receiver;
				result = run(() => use(resolveRPCPath(instance, path)));
			} finally {
				release();
			}
			// Without `await`, a rejected promise has no handler until a microtask later,
			// which older compatibility dates report as an unhandled rejection.
			return await result;
		});
	const read = () => enqueue(({ member }) => member);

	const fn = async function (...args: unknown[]) {
		return enqueue(({ parent, member }) => {
			if (typeof member === "function") {
				return Reflect.apply(member, parent, args);
			}
			const error = new TypeError(
				`${JSON.stringify(path.join("."))} is not a function.`
			);
			if (member instanceof Promise) {
				// `expect(stub.property).rejects` calls the property, as it looks like a
				// function. Let it see why the property's promise rejected.
				return member.then(() => {
					throw error;
				});
			}
			throw error;
		});
	} as Promise<unknown> & ((...args: unknown[]) => Promise<unknown>);
	fn.then = (onFulfilled, onRejected) => read().then(onFulfilled, onRejected);
	fn.catch = (onRejected) => read().catch(onRejected);
	fn.finally = (onFinally) => read().finally(onFinally);
	// `workerd` rejects own properties of an `RpcTarget`, which would hide members
	// with these names.
	Reflect.deleteProperty(fn, "name");
	Reflect.deleteProperty(fn, "length");

	return new Proxy(fn, {
		// Let `workerd` traverse the path before the receiver is loaded.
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
				receiver,
				queueOwner
			);
		},
	});
}

type ResolvedRPCPath = { parent: object; member: unknown };

/**
 * Resolve a path like `items.list` on an instance of a user's class.
 *
 * This mirrors `tryGetProperty()` in `workerd`, which isn't exposed to
 * JavaScript. `test/rpc-parity.test.ts` checks that both behave the same.
 * https://github.com/cloudflare/workerd/blob/12d79f4236ce9115700f348e7fb9dbd31246c6fc/src/workerd/api/worker-rpc.c%2B%2B#L2531
 *
 * @param instance The instance the path starts from
 * @param path The names of the members to access, with at least one name
 * @returns The resolved member and the receiver to call it with
 */
function resolveRPCPath(instance: object, path: string[]): ResolvedRPCPath {
	let parent = instance;
	let access: RPCMemberAccess = "class";
	let inStub = false;
	for (const key of path.slice(0, -1)) {
		const next = getRPCMember(parent, key, access);
		if (!isObject(next)) {
			throwRPCMemberNotImplemented(key);
		}
		if (Object.getPrototypeOf(next) === Object.prototype) {
			access = "own";
		} else if (next instanceof RpcTarget) {
			access = "class";
		} else if (
			isNativeInstance(next, RpcStub) ||
			isNativeInstance(next, ServiceStub) ||
			(inStub && isNativeInstance(next, RpcProperty))
		) {
			access = "class";
			inStub = true;
		} else if (
			typeof next === "function" &&
			!isNativeInstance(next, RpcProperty) &&
			!isNativeInstance(next, RpcPromise)
		) {
			access = "own";
		} else {
			throwRPCMemberNotImplemented(key);
		}
		parent = next;
	}
	return {
		parent,
		member: getRPCMember(parent, path[path.length - 1], access),
	};
}

/**
 * `workerd` only follows the prototype chain of a `Proxy` to find `RpcTarget`. It
 * doesn't treat a `Proxy` around one of its other classes as an instance of it.
 */
function isNativeInstance(
	value: object,
	nativeClass: abstract new () => object
): boolean {
	return !types.isProxy(value) && value instanceof nativeClass;
}

/**
 * Which members of an object can be accessed over RPC: its own properties, or
 * only the ones that its class defines.
 */
type RPCMemberAccess = "own" | "class";

function getRPCMember(
	parent: object,
	key: string,
	access: RPCMemberAccess
): unknown {
	if (Object.hasOwn(parent, key) !== (access === "own")) {
		throwRPCMemberNotImplemented(key);
	}
	const member: unknown = Reflect.get(parent, key);
	if (access === "class" && member === Reflect.get(Object.prototype, key)) {
		throwRPCMemberNotImplemented(key);
	}
	return member;
}

function throwRPCMemberNotImplemented(key: string): never {
	throw new TypeError(
		`The RPC receiver does not implement the method ${JSON.stringify(key)}.`
	);
}

function isObject(value: unknown): value is object {
	return (
		(typeof value === "object" && value !== null) || typeof value === "function"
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
 * Get the user's `WorkerEntrypoint` to access `key` on over RPC. `wrapper` here
 * is an instance of a `WorkerEntrypoint` wrapper (i.e. the return value of
 * `createWorkerEntrypointWrapper()`). This requires importing the `main` module
 * with Vite, so will always return a `Promise.`
 */
async function getWorkerEntrypointRPCReceiver(
	wrapper: WorkerEntrypoint<Cloudflare.Env>,
	entrypoint: string,
	key: string
): Promise<RPCReceiver> {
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

		assertRPCPropertyNotInstanceOnly(ctor, instance, key);
		return {
			instance,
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

			const receiver = getWorkerEntrypointRPCReceiver(this, entrypoint, key);
			return getRPCPropertyCallableThenable([key], receiver, this);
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

async function getDurableObjectRPCReceiver(
	wrapper: DurableObjectWrapper,
	className: string,
	key: string
): Promise<RPCReceiver> {
	const { mainPath, instanceCtor, instance } = await wrapper[kEnsureInstance]();
	if (!(instance instanceof DurableObjectClass)) {
		const message = `Expected ${className} exported by ${mainPath} be a subclass of \`DurableObject\` for RPC`;
		throw new TypeError(message);
	}
	assertRPCPropertyNotInstanceOnly(instanceCtor, instance, key);
	return { instance, run: (callback) => callback() };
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

		const receiver = getDurableObjectRPCReceiver(this, className, key);
		return getRPCPropertyCallableThenable([key], receiver, this);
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

			const receiver = getWorkerEntrypointRPCReceiver(
				this as unknown as WorkerEntrypoint<Cloudflare.Env>,
				entrypoint,
				key
			);
			return getRPCPropertyCallableThenable([key], receiver, this);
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
