// ═══════════════════════════════════════════════════════════════════════════
// TRIGGERS API
// Named types and helper factories for declaring event triggers.
// ═══════════════════════════════════════════════════════════════════════════

export interface FetchTriggerOptions {
	/**
	 * The [route](https://developers.cloudflare.com/workers/configuration/routing/routes/)
	 * pattern, such as `"example.com/*"`.
	 */
	pattern: string;
	/**
	 * The name or ID of the zone that the pattern belongs to. Required when the
	 * pattern is ambiguous.
	 */
	zone?: string;
}

/**
 * A trigger that invokes the Worker's `fetch()` handler for requests that match
 * a [route](https://developers.cloudflare.com/workers/configuration/routing/routes/).
 */
export interface FetchTrigger extends FetchTriggerOptions {
	type: "fetch";
}

export interface QueueConsumerTriggerOptions {
	/** The name of the queue to consume. */
	name: string;
	/**
	 * The name of the
	 * [dead letter queue](https://developers.cloudflare.com/queues/configuration/dead-letter-queues/)
	 * for messages that fail to be consumed.
	 */
	deadLetterQueue?: string;
	/** The maximum number of messages per batch. */
	maxBatchSize?: number;
	/** The maximum number of seconds to wait to fill a batch with messages. */
	maxBatchTimeout?: number;
	/**
	 * The maximum number of concurrent consumer invocations. If unset, the
	 * consumer scales to keep up with the message backlog. Refer to
	 * [Consumer concurrency](https://developers.cloudflare.com/queues/configuration/consumer-concurrency/).
	 */
	maxConcurrency?: number;
	/** The maximum number of retries for each message. */
	maxRetries?: number;
	/** The number of seconds to wait before retrying a message. */
	retryDelay?: number;
	/** The number of milliseconds before pulled messages become visible again. */
	visibilityTimeoutMs?: number;
}

/**
 * A trigger that invokes the Worker's `queue()` handler when messages arrive on
 * a [queue](https://developers.cloudflare.com/queues/).
 */
export interface QueueConsumerTrigger extends QueueConsumerTriggerOptions {
	type: "queue";
}

export interface ScheduledTriggerOptions {
	/**
	 * The [cron expression](https://developers.cloudflare.com/workers/configuration/cron-triggers/#supported-cron-expressions)
	 * that sets the schedule, such as `"0 * * * *"`.
	 */
	schedule: string;
}

/**
 * A trigger that invokes the Worker's `scheduled()` handler on a
 * [cron schedule](https://developers.cloudflare.com/workers/configuration/cron-triggers/).
 */
export interface ScheduledTrigger extends ScheduledTriggerOptions {
	type: "scheduled";
}

export interface EmailTriggerOptions {
	/**
	 * The [Email Routing](https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/)
	 * addresses that the Worker handles. Each entry is a recipient address, such
	 * as `"support@example.com"`, or a catch-all, such as `"*@example.com"`.
	 */
	addresses: string[];
}

/**
 * A trigger that invokes the Worker's `email()` handler for email that
 * [Email Routing](https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/)
 * receives at the given addresses.
 */
export interface EmailTrigger extends EmailTriggerOptions {
	type: "email";
}

interface ConnectTriggerOptionsBase {
	/** The port to listen on. */
	port: number;
	/**
	 * The address to bind to.
	 *
	 * @default "127.0.0.1"
	 */
	address?: string;
}

type TcpConnectTriggerOptions = ConnectTriggerOptionsBase & {
	/** The transport protocol. */
	protocol: "tcp";
};

type UdpConnectTriggerOptions = ConnectTriggerOptionsBase & {
	/** The transport protocol. */
	protocol: "udp";
	/** The idle timeout in milliseconds after which a peer flow is closed. */
	idleTimeoutMs?: number;
	/** The maximum number of pending datagram bytes per peer flow. */
	maxPendingBytes?: number;
};

export type ConnectTriggerOptions =
	| TcpConnectTriggerOptions
	| UdpConnectTriggerOptions;

/**
 * A trigger that invokes the Worker's
 * [`connect()` handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/connect/)
 * for TCP or UDP connections on a port.
 */
export type ConnectTrigger = ConnectTriggerOptions & { type: "connect" };

/** The methods of the `triggers` builder. */
export interface Triggers {
	/**
	 * A trigger that invokes the Worker's `fetch()` handler for requests that
	 * match a
	 * [route](https://developers.cloudflare.com/workers/configuration/routing/routes/).
	 */
	fetch(options: FetchTriggerOptions): FetchTrigger;
	/**
	 * A trigger that invokes the Worker's `queue()` handler when messages arrive
	 * on a [queue](https://developers.cloudflare.com/queues/).
	 */
	queue(options: QueueConsumerTriggerOptions): QueueConsumerTrigger;
	/**
	 * A trigger that invokes the Worker's `scheduled()` handler on a
	 * [cron schedule](https://developers.cloudflare.com/workers/configuration/cron-triggers/).
	 */
	scheduled(options: ScheduledTriggerOptions): ScheduledTrigger;
	/**
	 * A trigger that invokes the Worker's `email()` handler for email that
	 * [Email Routing](https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/)
	 * receives at the given addresses.
	 */
	email(options: EmailTriggerOptions): EmailTrigger;
	/**
	 * A trigger that invokes the Worker's
	 * [`connect()` handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/connect/)
	 * for TCP or UDP connections on a port.
	 */
	connect(options: ConnectTriggerOptions): ConnectTrigger;
}

/**
 * The builder for a Worker's `triggers`. Refer to
 * [Declare triggers](https://developers.cloudflare.com/cf/projects/cloudflare-config/#declare-triggers).
 *
 * @example
 * ```ts
 * import { defineConfig, triggers } from "cf/config";
 * import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
 *
 * export default defineConfig({
 *   worker: {
 *     name: "my-worker",
 *     compatibilityDate: "2026-12-01",
 *     entrypoint,
 *     triggers: [
 *       triggers.fetch({ pattern: "example.com/*", zone: "example.com" }),
 *       triggers.queue({ name: "my-queue" }),
 *       triggers.scheduled({ schedule: "0 * * * *" }),
 *       triggers.email({ addresses: ["support@example.com"] }),
 *       triggers.connect({ protocol: "tcp", port: 5432 }),
 *     ],
 *   },
 * });
 * ```
 */
export const triggers: Triggers = {
	fetch: (options) => ({ type: "fetch", ...options }),
	queue: (options) => ({ type: "queue", ...options }),
	scheduled: (options) => ({ type: "scheduled", ...options }),
	email: (options) => ({ type: "email", ...options }),
	connect: (options) => ({ type: "connect", ...options }),
};
