import { WorkflowInstanceIntrospectorHandle } from "@cloudflare/workflows-shared/src/introspection";
import { connect } from "cloudflare:sockets";
import { exports, WorkerEntrypoint } from "cloudflare:workers";
import { env } from "./env";
import type {
	ModifierCallback,
	WorkflowBinding,
	WorkflowInstanceIntrospector,
} from "@cloudflare/workflows-shared/src/types";

type OutboundHandler = (request: Request) => Response | Promise<Response>;

// Must match `FakeShape` and `StandIn` in `loaded-worker.ts`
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
	| { type: "hyperdrive"; connection?: Record<string, unknown> }
	| { type: "fake"; id: string; shape: FakeShape };

interface D1Query {
	sql: string;
	params: unknown[];
}

interface CreateWorkerSource {
	mainModule: string;
	modules: Record<string, string>;
	compatibilityDate: string | undefined;
	compatibilityFlags: string[];
	passthroughBindings: string[];
	standIns: Record<string, StandIn>;
}

interface CreateWorkerOptions {
	env?: Record<string, unknown>;
	props?: unknown;
	outbound?: OutboundHandler;
}

interface QueueMessageInit {
	body: unknown;
	id?: string;
	timestamp?: Date;
	attempts?: number;
}

/** The extra handlers a stub has with `service_binding_extra_handlers`. */
interface ExtraHandlersFetcher {
	scheduled(options?: {
		cron?: string;
		scheduledTime?: Date | number;
	}): Promise<{ outcome: string; noRetry: boolean }>;
	queue(
		queueName: string,
		messages: Required<QueueMessageInit>[]
	): Promise<unknown>;
}

/** The method a loaded Worker's Durable Object classes gain for alarms. */
interface AlarmTarget {
	__vitestRunAlarm(scheduledTime: number): Promise<void>;
}

// Must match `MARKER` in `loaded-worker.ts`
const MARKER = "__VITEST_POOL_WORKERS_CREATE_WORKER";

// Tests run inside the runner Durable Object, which hosts the Durable Objects
// of loaded Workers as facets, so tests can hold their stubs directly.
let runnerState: DurableObjectState | undefined;

/**
 * Records the runner Durable Object's state, which hosts facets.
 *
 * @param state The runner Durable Object's state.
 */
export function registerRunnerState(state: DurableObjectState): void {
	runnerState = state;
}

// Code of each loaded Worker, so every path (the test, the bridge, alarms and
// Workflows) reaches the same Worker through `LOADER.get()`.
const loadedWorkerCode = new Map<string, WorkerLoaderWorkerCode>();

function getLoadedWorker(workerId: string): WorkerStub {
	const code = loadedWorkerCode.get(workerId);
	if (code === undefined) {
		throw new Error(`Worker ${workerId} has been disposed`);
	}
	return env.__VITEST_POOL_WORKERS_LOADER.get(workerId, () => code);
}

// =============================================================================
// Live fakes, which stay in the test and are called through the bridge
// =============================================================================

const fakes = new Map<string, unknown>();

function containsFunction(value: unknown, depth = 0): boolean {
	if (typeof value === "function") {
		return true;
	}
	if (depth > 8 || value === null || typeof value !== "object") {
		return false;
	}
	return getFakeKeys(value).some((key) =>
		containsFunction((value as Record<string, unknown>)[key], depth + 1)
	);
}

/** Own keys plus methods from the prototype chain, so class instances work. */
function getFakeKeys(value: object): string[] {
	const keys = new Set(Object.keys(value));
	for (
		let proto = Object.getPrototypeOf(value) as object | null;
		proto !== null && proto !== Object.prototype;
		proto = Object.getPrototypeOf(proto) as object | null
	) {
		for (const key of Object.getOwnPropertyNames(proto)) {
			if (key !== "constructor") {
				keys.add(key);
			}
		}
	}
	return [...keys];
}

function describeFake(value: unknown, depth = 0): FakeShape {
	if (typeof value === "function") {
		return { kind: "function" };
	}
	if (
		depth <= 8 &&
		value !== null &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		containsFunction(value)
	) {
		return {
			kind: "object",
			properties: Object.fromEntries(
				getFakeKeys(value).map((key) => [
					key,
					describeFake((value as Record<string, unknown>)[key], depth + 1),
				])
			),
		};
	}
	return { kind: "value", value };
}

// Outbound handlers live in the test's isolate, keyed by the id the loaded
// Worker's `globalOutbound` stub carries in its props.
const outboundHandlers = new Map<string, OutboundHandler>();

/**
 * Receives outbound requests from Workers loaded by `createWorker()`. Without
 * a handler, requests go through the test's own `fetch()`, so request mocks
 * set up in the test (e.g. with MSW) apply to the loaded Worker too.
 */
export class __VITEST_POOL_WORKERS_CREATE_WORKER_OUTBOUND extends WorkerEntrypoint<
	Cloudflare.Env,
	{ id: string }
> {
	fetch(request: Request): Response | Promise<Response> {
		const handler = outboundHandlers.get(this.ctx.props.id);
		return handler === undefined ? fetch(request) : handler(request);
	}

	// TCP connections the loaded Worker opens with `connect()` arrive here too.
	// Open the same connection from the runner, where Hyperdrive's generated
	// hosts resolve, and relay the bytes both ways.
	async connect(socket: Socket): Promise<void> {
		const { localAddress } = await socket.opened;
		if (localAddress === undefined) {
			await socket.close();
			return;
		}
		const upstream = connect(localAddress);
		await Promise.all([
			socket.readable.pipeTo(upstream.writable),
			upstream.readable.pipeTo(socket.writable),
		]);
	}
}

// =============================================================================
// Durable Objects, hosted as facets of the runner Durable Object
// =============================================================================

function facetKey(workerId: string, className: string, name: string): string {
	return `${workerId}/${className}/${name}`;
}

// The facets each loaded Worker has used, so disposing it can delete them
const workerFacets = new Map<string, Set<string>>();

function getFacet(
	state: DurableObjectState,
	workerId: string,
	className: string,
	name: string
): Fetcher {
	const key = facetKey(workerId, className, name);
	let keys = workerFacets.get(workerId);
	if (keys === undefined) {
		keys = new Set();
		workerFacets.set(workerId, keys);
	}
	keys.add(key);
	return state.facets.get(key, () => ({
		class: getLoadedWorker(workerId).getDurableObjectClass(className),
		id: name,
	}));
}

function getRunnerState(): DurableObjectState {
	if (runnerState === undefined) {
		throw new Error("Durable Objects can only be used from inside a test");
	}
	return runnerState;
}

function getRunnerObject() {
	return env.__VITEST_POOL_WORKERS_RUNNER_OBJECT.getByName("singleton");
}

/**
 * Calls a method of a loaded Worker's Durable Object. Runs in the runner
 * Durable Object, which hosts it.
 */
export function callFacet(
	state: DurableObjectState,
	workerId: string,
	className: string,
	name: string,
	method: string,
	args: unknown[]
): Promise<unknown> {
	const facet = getFacet(state, workerId, className, name) as unknown as Record<
		string,
		(...args: unknown[]) => Promise<unknown>
	>;
	return facet[method](...args);
}

/** Sends a request to a loaded Worker's Durable Object. */
export function fetchFacet(
	state: DurableObjectState,
	workerId: string,
	className: string,
	name: string,
	request: Request
): Promise<Response> {
	return getFacet(state, workerId, className, name).fetch(request);
}

// Facets can't set alarms, so the runner keeps them and sets its own alarm for
// the earliest one.
const facetAlarms = new Map<
	string,
	{ time: number; workerId: string; className: string; name: string }
>();

async function scheduleRunnerAlarm(state: DurableObjectState): Promise<void> {
	let earliest: number | undefined;
	for (const { time } of facetAlarms.values()) {
		earliest = earliest === undefined ? time : Math.min(earliest, time);
	}
	if (earliest === undefined) {
		await state.storage.deleteAlarm();
	} else {
		await state.storage.setAlarm(earliest);
	}
}

/** Sets or clears the alarm of a loaded Worker's Durable Object. */
export async function setFacetAlarm(
	state: DurableObjectState,
	workerId: string,
	className: string,
	name: string,
	time: number | null
): Promise<void> {
	const key = facetKey(workerId, className, name);
	if (time === null) {
		facetAlarms.delete(key);
	} else {
		facetAlarms.set(key, { time, workerId, className, name });
	}
	await scheduleRunnerAlarm(state);
}

/** Returns the alarm of a loaded Worker's Durable Object. */
export function getFacetAlarm(
	workerId: string,
	className: string,
	name: string
): number | null {
	return facetAlarms.get(facetKey(workerId, className, name))?.time ?? null;
}

async function runFacetAlarm(
	state: DurableObjectState,
	key: string
): Promise<boolean> {
	const alarm = facetAlarms.get(key);
	if (alarm === undefined) {
		return false;
	}
	facetAlarms.delete(key);
	const facet = getFacet(
		state,
		alarm.workerId,
		alarm.className,
		alarm.name
	) as unknown as AlarmTarget;
	await facet.__vitestRunAlarm(alarm.time);
	return true;
}

/** Runs the alarms that are due. Called by the runner's own `alarm()`. */
export async function runDueFacetAlarms(
	state: DurableObjectState
): Promise<void> {
	const now = Date.now();
	for (const [key, { time }] of [...facetAlarms]) {
		if (time <= now) {
			await runFacetAlarm(state, key);
		}
	}
	await scheduleRunnerAlarm(state);
}

// =============================================================================
// Workflows, run by the runner's engine and forwarded to the loaded Worker
// =============================================================================

// The loaded Worker that created each Workflow instance, so the runner's
// Workflow class can forward `run()` to it.
const workflowOwners = new Map<string, string>();

/**
 * Returns the loaded Worker that created a Workflow instance, if any.
 *
 * @param instanceId The Workflow instance's id.
 * @returns A stub for the loaded Worker, or `undefined`.
 */
export function getWorkflowOwner(instanceId: string): WorkerStub | undefined {
	const workerId = workflowOwners.get(instanceId);
	return workerId === undefined ? undefined : getLoadedWorker(workerId);
}

function getWorkflow(binding: string): Workflow {
	return env[binding] as Workflow;
}

/** The same binding, typed with the test-only methods introspection uses. */
function getWorkflowBinding(binding: string): WorkflowBinding {
	return env[binding] as unknown as WorkflowBinding;
}

// What a test's `worker.introspectWorkflow()` applies to the instances that
// Worker creates, and the instances it has seen, keyed by Worker and binding
interface WorkflowScope {
	modifiers: ModifierCallback[];
	instanceIds: string[];
}
const workflowScopes = new Map<string, WorkflowScope>();

/**
 * Records which loaded Worker created a Workflow instance, and applies the
 * test's modifications to it, before the engine can start it.
 */
async function prepareWorkflowInstance(
	workerId: string,
	binding: string,
	instanceId: string
): Promise<void> {
	workflowOwners.set(instanceId, workerId);
	const scope = workflowScopes.get(`${workerId}/${binding}`);
	if (scope === undefined) {
		return;
	}
	scope.instanceIds.push(instanceId);
	if (scope.modifiers.length > 0) {
		const instance = new WorkflowInstanceIntrospectorHandle(
			getWorkflowBinding(binding),
			instanceId
		);
		for (const modifier of scope.modifiers) {
			await instance.modify(modifier);
		}
	}
}

function introspectOwnWorkflow(workerId: string, binding: string) {
	const key = `${workerId}/${binding}`;
	const scope: WorkflowScope = { modifiers: [], instanceIds: [] };
	workflowScopes.set(key, scope);
	const instances = new Map<string, WorkflowInstanceIntrospector>();
	const dispose = async () => {
		workflowScopes.delete(key);
		await Promise.all([...instances.values()].map((i) => i.dispose()));
		instances.clear();
	};
	return {
		/** Applies `modifier` to every instance this Worker creates from now on. */
		async modifyAll(modifier: ModifierCallback) {
			scope.modifiers.push(modifier);
		},
		/** Returns introspectors for the instances this Worker has created. */
		async get() {
			for (const instanceId of scope.instanceIds) {
				if (!instances.has(instanceId)) {
					instances.set(
						instanceId,
						new WorkflowInstanceIntrospectorHandle(
							getWorkflowBinding(binding),
							instanceId
						)
					);
				}
			}
			return [...instances.values()];
		},
		dispose,
		[Symbol.asyncDispose]: dispose,
	};
}

/**
 * Receives calls from the stand-ins in a loaded Worker's `env`.
 */
export class __VITEST_POOL_WORKERS_CREATE_WORKER_BRIDGE extends WorkerEntrypoint<
	Cloudflare.Env,
	{ workerId: string }
> {
	durableObjectFetch(className: string, name: string, request: Request) {
		return getRunnerObject().__vitestFetchFacet(
			this.ctx.props.workerId,
			className,
			name,
			request
		);
	}

	durableObjectCall(
		className: string,
		name: string,
		method: string,
		args: unknown[]
	) {
		return getRunnerObject().__vitestCallFacet(
			this.ctx.props.workerId,
			className,
			name,
			method,
			args
		);
	}

	setAlarm(className: string, name: string, time: number | null) {
		return getRunnerObject().__vitestSetFacetAlarm(
			this.ctx.props.workerId,
			className,
			name,
			time
		);
	}

	getAlarm(className: string, name: string) {
		return getFacetAlarm(this.ctx.props.workerId, className, name);
	}

	async workflowCreate(
		binding: string,
		options: WorkflowInstanceCreateOptions = {}
	) {
		const id = options.id ?? crypto.randomUUID();
		await prepareWorkflowInstance(this.ctx.props.workerId, binding, id);
		const instance = await getWorkflow(binding).create({
			...options,
			id,
		});
		return instance.id;
	}

	async workflowCreateBatch(
		binding: string,
		batch: WorkflowInstanceCreateOptions[]
	) {
		const withIds = batch.map((options) => ({
			...options,
			id: options.id ?? crypto.randomUUID(),
		}));
		for (const { id } of withIds) {
			await prepareWorkflowInstance(this.ctx.props.workerId, binding, id);
		}
		const workflow = getWorkflow(binding);
		const instances = await Promise.all(
			withIds.map((options) => workflow.create(options))
		);
		return instances.map((instance) => instance.id);
	}

	async workflowGet(binding: string, id: string) {
		const instance = await getWorkflow(binding).get(id);
		return instance.id;
	}

	async workflowCall(
		binding: string,
		id: string,
		method: string,
		args: unknown[]
	) {
		const instance = (await getWorkflow(binding).get(id)) as unknown as Record<
			string,
			(...args: unknown[]) => unknown
		>;
		return instance[method](...args);
	}

	hyperdriveConnect(name: string, outgoing: ReadableStream<Uint8Array>) {
		return connectHyperdrive(this.ctx, name, outgoing);
	}

	/** Calls a function of one of the test's live fakes. */
	fakeCall(id: string, path: string[], args: unknown[]) {
		let target: unknown = fakes.get(id);
		let receiver: unknown;
		for (const key of path) {
			receiver = target;
			target = (target as Record<string, unknown>)[key];
		}
		if (typeof target !== "function") {
			throw new TypeError(`The fake's \`${path.join(".")}\` is not a function`);
		}
		return target.apply(receiver, args) as unknown;
	}

	/** Calls a method of one of the runner's local bindings (KV, queues, ...). */
	bindingCall(name: string, method: string, args: unknown[]) {
		const binding = env[name] as Record<
			string,
			(...args: unknown[]) => unknown
		>;
		return binding[method](...args);
	}

	d1Query(name: string, query: D1Query, method: string, args: unknown[]) {
		const statement = (env[name] as D1Database)
			.prepare(query.sql)
			.bind(...query.params) as unknown as Record<
			string,
			(...args: unknown[]) => unknown
		>;
		return statement[method](...args);
	}

	d1Batch(name: string, queries: D1Query[]) {
		const database = env[name] as D1Database;
		return database.batch(
			queries.map((query) => database.prepare(query.sql).bind(...query.params))
		);
	}

	async r2Call(name: string, method: string, args: unknown[]) {
		const bucket = env[name] as R2Bucket;
		switch (method) {
			case "head":
				return toPlainR2Object(await bucket.head(args[0] as string));
			case "get": {
				const object = await bucket.get(
					args[0] as string,
					args[1] as R2GetOptions | undefined
				);
				return object === null
					? null
					: {
							...toPlainR2Object(object),
							body: "body" in object ? object.body : undefined,
						};
			}
			case "put":
				return toPlainR2Object(
					await bucket.put(
						args[0] as string,
						args[1] as ReadableStream | ArrayBuffer | string | null,
						args[2] as R2PutOptions | undefined
					)
				);
			case "delete":
				return bucket.delete(args[0] as string | string[]);
			case "list": {
				const result = await bucket.list(args[0] as R2ListOptions | undefined);
				return { ...result, objects: result.objects.map(toPlainR2Object) };
			}
			default:
				throw new Error(
					`R2 \`${method}()\` isn't supported in \`createWorker()\``
				);
		}
	}
}

/** Opens a socket with the runner's Hyperdrive binding, relayed over streams. */
function connectHyperdrive(
	ctx: ExecutionContext,
	name: string,
	outgoing: ReadableStream<Uint8Array>
): ReadableStream<Uint8Array> {
	const socket = (env[name] as Hyperdrive).connect();
	// Keep this request alive while the loaded Worker writes to the socket
	ctx.waitUntil(outgoing.pipeTo(socket.writable).catch(() => {}));
	return socket.readable;
}

/** R2 objects can't cross RPC, so send their properties instead. */
function toPlainR2Object(object: R2Object | null) {
	if (object === null) {
		return null;
	}
	return {
		key: object.key,
		version: object.version,
		size: object.size,
		etag: object.etag,
		httpEtag: object.httpEtag,
		uploaded: object.uploaded,
		httpMetadata: object.httpMetadata,
		customMetadata: object.customMetadata,
		range: object.range,
		storageClass: object.storageClass,
	};
}

// =============================================================================
// createWorker()
// =============================================================================

async function getCreateWorkerSource(): Promise<CreateWorkerSource> {
	const response = await env.__VITEST_POOL_WORKERS_LOOPBACK_SERVICE.fetch(
		"http://placeholder/create-worker"
	);
	if (!response.ok) {
		throw new Error(await response.text());
	}
	return response.json();
}

function toAbsoluteUrl(input: RequestInfo | URL): RequestInfo | URL {
	return typeof input === "string" ? new URL(input, "http://localhost") : input;
}

/**
 * Loads the Worker under test into its own isolate, with the given env, props
 * and outbound handler. See the public `cloudflare:test` types for docs.
 *
 * @param options What the loaded Worker sees.
 * @returns A handle for calling the loaded Worker.
 */
export async function createWorker(options: CreateWorkerOptions = {}) {
	const source = await getCreateWorkerSource();
	const id = crypto.randomUUID();

	const workerEnv: Record<string, unknown> = {};
	for (const name of source.passthroughBindings) {
		workerEnv[name] = env[name];
	}
	// The test's values replace configured bindings. Values with functions
	// (e.g. `vi.fn()`) stay here and are called through the bridge.
	const standIns = { ...source.standIns };
	// Hyperdrive's connection details are runtime values, so copy them now
	for (const [name, standIn] of Object.entries(standIns)) {
		if (standIn.type === "hyperdrive") {
			const hyperdrive = env[name] as Hyperdrive;
			standIns[name] = {
				type: "hyperdrive",
				connection: {
					connectionString: hyperdrive.connectionString,
					host: hyperdrive.host,
					port: hyperdrive.port,
					user: hyperdrive.user,
					password: hyperdrive.password,
					database: hyperdrive.database,
				},
			};
		}
	}
	const fakeIds: string[] = [];
	for (const [name, value] of Object.entries(options.env ?? {})) {
		if (containsFunction(value)) {
			const fakeId = `${id}/${name}`;
			fakes.set(fakeId, value);
			fakeIds.push(fakeId);
			standIns[name] = { type: "fake", id: fakeId, shape: describeFake(value) };
		} else {
			delete standIns[name];
			workerEnv[name] = value;
		}
	}
	workerEnv[MARKER] = {
		bridge: exports.__VITEST_POOL_WORKERS_CREATE_WORKER_BRIDGE({
			props: { workerId: id },
		}),
		standIns,
	};

	if (options.outbound !== undefined) {
		outboundHandlers.set(id, options.outbound);
	}

	loadedWorkerCode.set(id, {
		compatibilityDate: source.compatibilityDate ?? "2025-01-01",
		compatibilityFlags: source.compatibilityFlags,
		mainModule: source.mainModule,
		modules: source.modules,
		env: workerEnv,
		globalOutbound: exports.__VITEST_POOL_WORKERS_CREATE_WORKER_OUTBOUND({
			props: { id },
		}),
	});
	const stub = getLoadedWorker(id);
	const defaultEntrypoint = stub.getEntrypoint(undefined, {
		props: options.props,
	});
	const extraHandlers = defaultEntrypoint as unknown as ExtraHandlersFetcher;
	const backgroundWork = stub.getEntrypoint(
		"__VITEST_POOL_WORKERS_LOADED_WORKER"
	) as unknown as { pendingWaitUntil(): Promise<number> };
	// Polls with `scheduler.wait()`, which Vitest's fake timers don't replace
	const settled = async () => {
		while ((await backgroundWork.pendingWaitUntil()) > 0) {
			await scheduler.wait(1);
		}
	};
	const thenSettled = async <T>(result: Promise<T>): Promise<T> => {
		const value = await result;
		await settled();
		return value;
	};

	return {
		fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
			return thenSettled(defaultEntrypoint.fetch(toAbsoluteUrl(input), init));
		},
		scheduled(scheduledOptions?: {
			cron?: string;
			scheduledTime?: Date | number;
		}) {
			return thenSettled(extraHandlers.scheduled(scheduledOptions));
		},
		queue(queueName: string, messages: QueueMessageInit[]) {
			return thenSettled(
				extraHandlers.queue(
					queueName,
					messages.map((message) => ({
						id: message.id ?? crypto.randomUUID(),
						timestamp: message.timestamp ?? new Date(),
						attempts: message.attempts ?? 1,
						body: message.body,
					}))
				)
			);
		},
		settled,
		entrypoint(name: string, entrypointOptions?: { props?: unknown }) {
			return stub.getEntrypoint(name, { props: entrypointOptions?.props });
		},
		durableObject(className: string, name: string) {
			return getFacet(getRunnerState(), id, className, name);
		},
		restartDurableObject(className: string, name: string) {
			getRunnerState().facets.abort(
				facetKey(id, className, name),
				new Error(`${className} "${name}" was restarted`)
			);
		},
		async introspectWorkflow(binding: string) {
			return introspectOwnWorkflow(id, binding);
		},
		runDurableObjectAlarm(className: string, name: string) {
			return runFacetAlarm(getRunnerState(), facetKey(id, className, name));
		},
		async [Symbol.asyncDispose]() {
			outboundHandlers.delete(id);
			for (const fakeId of fakeIds) {
				fakes.delete(fakeId);
			}
			const state = getRunnerState();
			for (const key of workerFacets.get(id) ?? []) {
				facetAlarms.delete(key);
				state.facets.delete(key);
			}
			workerFacets.delete(id);
			await scheduleRunnerAlarm(state);
			loadedWorkerCode.delete(id);
		},
	};
}
