import { exports, WorkerEntrypoint } from "cloudflare:workers";
import { env } from "./env";

type OutboundHandler = (request: Request) => Response | Promise<Response>;

interface CreateWorkerSource {
	mainModule: string;
	modules: Record<string, string>;
	compatibilityDate: string | undefined;
	compatibilityFlags: string[];
	passthroughBindings: string[];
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
}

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

	const workerEnv: Record<string, unknown> = {};
	for (const name of source.passthroughBindings) {
		workerEnv[name] = env[name];
	}
	Object.assign(workerEnv, options.env);

	const id = crypto.randomUUID();
	if (options.outbound !== undefined) {
		outboundHandlers.set(id, options.outbound);
	}

	const stub = env.__VITEST_POOL_WORKERS_LOADER.load({
		compatibilityDate: source.compatibilityDate ?? "2025-01-01",
		compatibilityFlags: source.compatibilityFlags,
		mainModule: source.mainModule,
		modules: source.modules,
		env: workerEnv,
		globalOutbound: exports.__VITEST_POOL_WORKERS_CREATE_WORKER_OUTBOUND({
			props: { id },
		}),
	});
	const defaultEntrypoint = stub.getEntrypoint(undefined, {
		props: options.props,
	});
	const extraHandlers = defaultEntrypoint as unknown as ExtraHandlersFetcher;

	return {
		fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
			return defaultEntrypoint.fetch(toAbsoluteUrl(input), init);
		},
		scheduled(scheduledOptions?: {
			cron?: string;
			scheduledTime?: Date | number;
		}) {
			return extraHandlers.scheduled(scheduledOptions);
		},
		queue(queueName: string, messages: QueueMessageInit[]) {
			return extraHandlers.queue(
				queueName,
				messages.map((message) => ({
					id: message.id ?? crypto.randomUUID(),
					timestamp: message.timestamp ?? new Date(),
					attempts: message.attempts ?? 1,
					body: message.body,
				}))
			);
		},
		entrypoint(name: string, entrypointOptions?: { props?: unknown }) {
			return stub.getEntrypoint(name, { props: entrypointOptions?.props });
		},
		async [Symbol.asyncDispose]() {
			outboundHandlers.delete(id);
		},
	};
}
