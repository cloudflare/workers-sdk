// Runs inside Workers loaded by `createWorker()`. It wraps the Worker's exports
// so bindings the runner can't hand over directly (Durable Object namespaces,
// Workflows) are replaced with stand-ins that route back to the runner, and so
// Durable Object alarms, which facets can't set, are kept by the runner.
import {
	DurableObject,
	WorkerEntrypoint,
	WorkflowEntrypoint,
	withEnv,
} from "cloudflare:workers";

interface Bridge {
	durableObjectFetch(
		className: string,
		name: string,
		request: Request
	): Promise<Response>;
	durableObjectCall(
		className: string,
		name: string,
		method: string,
		args: unknown[]
	): Promise<unknown>;
	setAlarm(className: string, name: string, time: number | null): Promise<void>;
	getAlarm(className: string, name: string): Promise<number | null>;
	workflowCreate(binding: string, options?: unknown): Promise<string>;
	workflowCreateBatch(binding: string, batch: unknown[]): Promise<string[]>;
	workflowGet(binding: string, id: string): Promise<string>;
	workflowCall(
		binding: string,
		id: string,
		method: string,
		args: unknown[]
	): Promise<unknown>;
}

type StandIn =
	| { type: "durable-object"; className: string }
	| { type: "workflow" };

const MARKER = "__VITEST_POOL_WORKERS_CREATE_WORKER";

interface Marker {
	bridge: Bridge;
	standIns: Record<string, StandIn>;
}

type Env = Record<string, unknown>;

const preparedEnvs = new WeakMap<object, Env>();

function getMarker(env: Env): Marker {
	return env[MARKER] as Marker;
}

/** Replaces the runner's markers with the stand-ins the Worker's code expects. */
function prepareEnv(env: Env): Env {
	const cached = preparedEnvs.get(env);
	if (cached !== undefined) {
		return cached;
	}
	const { bridge, standIns } = getMarker(env);
	const prepared: Env = { ...env };
	delete prepared[MARKER];
	for (const [name, standIn] of Object.entries(standIns)) {
		prepared[name] =
			standIn.type === "durable-object"
				? createNamespace(bridge, standIn.className)
				: createWorkflow(bridge, name);
	}
	preparedEnvs.set(env, prepared);
	return prepared;
}

function createId(name: string) {
	return {
		name,
		toString: () => name,
		equals: (other: { name?: string } | undefined) => other?.name === name,
	};
}

function createDurableObjectStub(
	bridge: Bridge,
	className: string,
	name: string
) {
	return new Proxy(
		{},
		{
			get(_, property) {
				if (property === "fetch") {
					return (input: RequestInfo | URL, init?: RequestInit) =>
						bridge.durableObjectFetch(
							className,
							name,
							new Request(input, init)
						);
				}
				if (property === "id") {
					return createId(name);
				}
				if (property === "name") {
					return name;
				}
				if (typeof property !== "string" || property === "then") {
					return undefined;
				}
				return (...args: unknown[]) =>
					bridge.durableObjectCall(className, name, property, args);
			},
		}
	);
}

function createNamespace(bridge: Bridge, className: string) {
	const get = (id: { name?: string; toString(): string }) =>
		createDurableObjectStub(bridge, className, id.name ?? id.toString());
	const namespace = {
		idFromName: createId,
		idFromString: createId,
		newUniqueId: () => createId(crypto.randomUUID()),
		get,
		getByName: (name: string) => get(createId(name)),
		jurisdiction: () => namespace,
	};
	return namespace;
}

function createWorkflowInstance(bridge: Bridge, binding: string, id: string) {
	const call =
		(method: string) =>
		(...args: unknown[]) =>
			bridge.workflowCall(binding, id, method, args);
	return {
		id,
		status: call("status"),
		pause: call("pause"),
		resume: call("resume"),
		terminate: call("terminate"),
		restart: call("restart"),
		sendEvent: call("sendEvent"),
	};
}

function createWorkflow(bridge: Bridge, binding: string) {
	return {
		async create(options?: unknown) {
			const id = await bridge.workflowCreate(binding, options);
			return createWorkflowInstance(bridge, binding, id);
		},
		async createBatch(batch: unknown[]) {
			const ids = await bridge.workflowCreateBatch(binding, batch);
			return ids.map((id) => createWorkflowInstance(bridge, binding, id));
		},
		async get(id: string) {
			await bridge.workflowGet(binding, id);
			return createWorkflowInstance(bridge, binding, id);
		},
	};
}

type Constructor = new (...args: any[]) => object; // eslint-disable-line @typescript-eslint/no-explicit-any -- Matches any user class

function wrapDurableObject(Base: Constructor, className: string): Constructor {
	return class extends Base {
		constructor(ctx: DurableObjectState, env: Env) {
			const { bridge } = getMarker(env);
			const name = ctx.id.name ?? ctx.id.toString();
			// Facets can't set alarms, so the runner keeps them and calls back
			Object.defineProperties(ctx.storage, {
				setAlarm: {
					value: (time: number | Date) =>
						bridge.setAlarm(
							className,
							name,
							typeof time === "number" ? time : time.getTime()
						),
				},
				getAlarm: { value: () => bridge.getAlarm(className, name) },
				deleteAlarm: {
					value: () => bridge.setAlarm(className, name, null),
				},
			});
			super(ctx, prepareEnv(env));
		}

		async __vitestRunAlarm(scheduledTime: number) {
			const alarm = (this as { alarm?: (info: AlarmInvocationInfo) => unknown })
				.alarm;
			await alarm?.call(this, {
				retryCount: 0,
				isRetry: false,
				scheduledTime,
			});
		}
	};
}

function wrapEntrypoint(Base: Constructor): Constructor {
	return class extends Base {
		constructor(ctx: ExecutionContext, env: Env) {
			super(ctx, prepareEnv(env));
		}
	};
}

function wrapHandlers(handlers: Record<string, unknown>) {
	const wrapped: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(handlers)) {
		wrapped[key] =
			typeof value === "function"
				? (arg: unknown, env: Env, ctx: ExecutionContext) => {
						const prepared = prepareEnv(env);
						return withEnv(prepared, () =>
							value.call(handlers, arg, prepared, ctx)
						);
					}
				: value;
	}
	return wrapped;
}

/**
 * Wraps one of the Worker's exports so it sees the stand-ins.
 *
 * @param value The exported value.
 * @param name The export's name.
 * @returns The value the loaded Worker exports instead.
 */
export function wrapExport(value: unknown, name: string): unknown {
	if (typeof value === "function") {
		const ctor = value as Constructor;
		if (ctor.prototype instanceof DurableObject) {
			return wrapDurableObject(ctor, name);
		}
		if (
			ctor.prototype instanceof WorkerEntrypoint ||
			ctor.prototype instanceof WorkflowEntrypoint
		) {
			return wrapEntrypoint(ctor);
		}
		return value;
	}
	if (typeof value === "object" && value !== null) {
		return wrapHandlers(value as Record<string, unknown>);
	}
	return value;
}
