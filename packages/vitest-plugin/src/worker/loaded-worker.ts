// Runs inside Workers loaded by `createWorker()`. It wraps the Worker's exports
// so that:
// - bindings the runner can't hand over directly (local KV, D1, R2, queues,
//   Durable Object namespaces, Workflows, and the test's live fakes) are
//   replaced with stand-ins that route back to the runner;
// - Durable Object alarms, which facets can't set, are kept by the runner;
// - `waitUntil()` work is counted, so the test can wait for it.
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
	fakeCall(id: string, path: string[], args: unknown[]): Promise<unknown>;
	bindingCall(name: string, method: string, args: unknown[]): Promise<unknown>;
	d1Query(
		name: string,
		query: D1Query,
		method: string,
		args: unknown[]
	): Promise<unknown>;
	d1Batch(name: string, queries: D1Query[]): Promise<unknown>;
	r2Call(name: string, method: string, args: unknown[]): Promise<unknown>;
	hyperdriveConnect(
		name: string,
		outgoing: ReadableStream<Uint8Array>
	): Promise<ReadableStream<Uint8Array>>;
}

/** A Hyperdrive binding's connection details, copied from the runner's. */
interface HyperdriveConnection {
	connectionString: string;
	host: string;
	port: number;
	user: string;
	password: string;
	database: string;
}

interface D1Query {
	sql: string;
	params: unknown[];
}

/** A live fake's shape: its functions are called back in the test. */
type FakeShape =
	| { kind: "function" }
	| { kind: "object"; properties: Record<string, FakeShape> }
	| { kind: "value"; value: unknown };

type StandIn =
	| { type: "durable-object"; className: string }
	| { type: "workflow" }
	| { type: "binding" }
	| { type: "d1" }
	| { type: "r2" }
	| { type: "hyperdrive"; connection: HyperdriveConnection }
	| { type: "fake"; id: string; shape: FakeShape };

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
		prepared[name] = createStandIn(bridge, name, standIn);
	}
	preparedEnvs.set(env, prepared);
	return prepared;
}

function createStandIn(bridge: Bridge, name: string, standIn: StandIn) {
	switch (standIn.type) {
		case "durable-object":
			return createNamespace(bridge, standIn.className);
		case "workflow":
			return createWorkflow(bridge, name);
		case "binding":
			return createForwardedBinding(bridge, name);
		case "d1":
			return createD1Database(bridge, name);
		case "r2":
			return createR2Bucket(bridge, name);
		case "hyperdrive":
			return createHyperdrive(bridge, name, standIn.connection);
		case "fake":
			return createFake(bridge, standIn.id, standIn.shape, []);
	}
}

/** A binding whose methods take and return values that can cross RPC (KV, queues). */
function createForwardedBinding(bridge: Bridge, name: string) {
	return new Proxy(
		{},
		{
			get(_, method) {
				if (typeof method !== "string" || method === "then") {
					return undefined;
				}
				return (...args: unknown[]) => bridge.bindingCall(name, method, args);
			},
		}
	);
}

function createFake(
	bridge: Bridge,
	id: string,
	shape: FakeShape,
	path: string[]
): unknown {
	switch (shape.kind) {
		case "function":
			return (...args: unknown[]) => bridge.fakeCall(id, path, args);
		case "object":
			return Object.fromEntries(
				Object.entries(shape.properties).map(([key, property]) => [
					key,
					createFake(bridge, id, property, [...path, key]),
				])
			);
		case "value":
			return shape.value;
	}
}

// D1 statements can't cross RPC, so the stand-in records the SQL and its
// parameters, and the runner runs them on the real database.
function createD1Database(bridge: Bridge, name: string) {
	const statement = (query: D1Query) => {
		const run =
			(method: string) =>
			(...args: unknown[]) =>
				bridge.d1Query(name, query, method, args);
		return {
			__vitestD1Query: query,
			bind: (...params: unknown[]) => statement({ sql: query.sql, params }),
			first: run("first"),
			all: run("all"),
			run: run("run"),
			raw: run("raw"),
		};
	};
	const database = {
		prepare: (sql: string) => statement({ sql, params: [] }),
		batch: (statements: { __vitestD1Query: D1Query }[]) =>
			bridge.d1Batch(
				name,
				statements.map((s) => s.__vitestD1Query)
			),
		exec: (sql: string) => bridge.bindingCall(name, "exec", [sql]),
		dump: () => bridge.bindingCall(name, "dump", []),
		withSession: () => database,
	};
	return database;
}

interface PlainR2Object {
	httpMetadata?: R2HTTPMetadata;
	body?: ReadableStream;
	[key: string]: unknown;
}

function toR2Object(plain: PlainR2Object | null) {
	if (plain === null) {
		return null;
	}
	const object: Record<string, unknown> = {
		...plain,
		writeHttpMetadata(headers: Headers) {
			const metadata = plain.httpMetadata ?? {};
			const fields: [keyof R2HTTPMetadata, string][] = [
				["contentType", "Content-Type"],
				["contentLanguage", "Content-Language"],
				["contentDisposition", "Content-Disposition"],
				["contentEncoding", "Content-Encoding"],
				["cacheControl", "Cache-Control"],
			];
			for (const [field, header] of fields) {
				const value = metadata[field];
				if (typeof value === "string") {
					headers.set(header, value);
				}
			}
			if (metadata.cacheExpiry instanceof Date) {
				headers.set("Expires", metadata.cacheExpiry.toUTCString());
			}
		},
	};
	const body = plain.body;
	if (body !== undefined) {
		const response = new Response(body);
		Object.assign(object, {
			get bodyUsed() {
				return response.bodyUsed;
			},
			arrayBuffer: () => response.arrayBuffer(),
			bytes: () => response.bytes(),
			text: () => response.text(),
			json: () => response.json(),
			blob: () => response.blob(),
		});
	}
	return object;
}

// R2 objects can't cross RPC, so the runner sends their properties and body,
// and the stand-in rebuilds them.
function createR2Bucket(bridge: Bridge, name: string) {
	const call = (method: string, args: unknown[]) =>
		bridge.r2Call(name, method, args);
	return {
		head: async (key: string) =>
			toR2Object((await call("head", [key])) as PlainR2Object | null),
		get: async (key: string, options?: R2GetOptions) =>
			toR2Object((await call("get", [key, options])) as PlainR2Object | null),
		put: async (key: string, value: unknown, options?: R2PutOptions) =>
			toR2Object(
				(await call("put", [
					key,
					// Streams lose their length over RPC, which R2 needs
					value instanceof Blob || value instanceof ReadableStream
						? await new Response(value).arrayBuffer()
						: value,
					options,
				])) as PlainR2Object | null
			),
		delete: (keys: string | string[]) => call("delete", [keys]),
		list: async (options?: R2ListOptions) => {
			const result = (await call("list", [options])) as {
				objects: PlainR2Object[];
			};
			return { ...result, objects: result.objects.map(toR2Object) };
		},
	};
}

// Sockets can't cross RPC, so `connect()` relays bytes over a pair of streams to
// a socket the runner opens with its own Hyperdrive binding.
function createHyperdrive(
	bridge: Bridge,
	name: string,
	connection: HyperdriveConnection
) {
	return {
		...connection,
		connect() {
			const outgoing = new TransformStream<Uint8Array, Uint8Array>();
			const incoming = new TransformStream<Uint8Array, Uint8Array>();
			let resolveClosed: () => void = () => {};
			const closed = new Promise<void>((resolve) => {
				resolveClosed = resolve;
			});
			const opened = bridge
				.hyperdriveConnect(name, outgoing.readable)
				.then((readable) => {
					void readable
						.pipeTo(incoming.writable)
						.catch(() => {})
						.finally(resolveClosed);
					return {};
				});
			return {
				readable: incoming.readable,
				writable: outgoing.writable,
				opened,
				closed,
				upgraded: false,
				secureTransport: "off",
				async close() {
					await outgoing.writable.close().catch(() => {});
					resolveClosed();
				},
				startTls() {
					throw new Error(
						"`startTls()` isn't supported for Hyperdrive in `createWorker()`"
					);
				},
			};
		},
	};
}

// `waitUntil()` work still running in this Worker, which the test waits for
let pendingWaitUntil = 0;

function trackWaitUntil(promise: unknown): Promise<unknown> {
	pendingWaitUntil++;
	return Promise.resolve(promise).finally(() => {
		pendingWaitUntil--;
	});
}

function trackingContext<T extends object>(ctx: T): T {
	return new Proxy(ctx, {
		get(target, property) {
			const value = Reflect.get(target, property, target) as unknown;
			if (property === "waitUntil" && typeof value === "function") {
				return (promise: unknown) =>
					value.call(target, trackWaitUntil(promise));
			}
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/** Lets the runner ask how much `waitUntil()` work is still running. */
export class __VITEST_POOL_WORKERS_LOADED_WORKER extends WorkerEntrypoint {
	pendingWaitUntil(): number {
		return pendingWaitUntil;
	}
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
			const waitUntil = ctx.waitUntil.bind(ctx);
			Object.defineProperty(ctx, "waitUntil", {
				value: (promise: Promise<unknown>) =>
					waitUntil(trackWaitUntil(promise)),
			});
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

function wrapEntrypoint(
	Base: Constructor,
	tracksWaitUntil: boolean
): Constructor {
	return class extends Base {
		constructor(ctx: ExecutionContext, env: Env) {
			// `WorkflowEntrypoint` only accepts the runtime's own context
			super(tracksWaitUntil ? trackingContext(ctx) : ctx, prepareEnv(env));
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
							value.call(handlers, arg, prepared, trackingContext(ctx))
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
		if (ctor.prototype instanceof WorkerEntrypoint) {
			return wrapEntrypoint(ctor, true);
		}
		if (ctor.prototype instanceof WorkflowEntrypoint) {
			return wrapEntrypoint(ctor, false);
		}
		return value;
	}
	if (typeof value === "object" && value !== null) {
		return wrapHandlers(value as Record<string, unknown>);
	}
	return value;
}
