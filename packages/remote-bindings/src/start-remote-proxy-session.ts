import { randomUUID } from "node:crypto";
import events from "node:events";
import { UserError } from "@cloudflare/workers-utils";
import chalk from "chalk";
import { DeferredPromise } from "miniflare";
import remoteBindingsWorkerSource from "worker:remoteBindings/ProxyServerWorker";
import { initLogger } from "./logger";
import { DevEnv } from "./startDevWorker/DevEnv";
import { CLI_COMMANDS, RemoteSessionAuthenticationError } from "./utils/remote";
import type { RemoteBindingsLogger } from "./logger";
import type { RemoteBindingsCliDisplayName } from "./utils/remote";
import type {
	AsyncHook,
	CfAccount,
	StartDevWorkerInput,
} from "@cloudflare/workers-utils";
import type { Config } from "@cloudflare/workers-utils/config";
import type { RemoteProxyConnectionString } from "miniflare";

type ErrorEvent = {
	type: "error";
	reason: string;
	cause: unknown;
};

export type StartRemoteProxySessionOptions = {
	workerName?: string;
	/** Resolves the account ID and API token for the session. */
	auth: AsyncHook<CfAccount>;
	/** If running in a non-public compliance region, set this here. */
	complianceRegion?: Config["compliance_region"];
	/** Consumer name used in actionable error messages. */
	cliDisplayName: RemoteBindingsCliDisplayName;
	logger: RemoteBindingsLogger;
};

function isErrorEvent(error: unknown): error is ErrorEvent {
	return (
		typeof error === "object" &&
		error !== null &&
		"type" in error &&
		error.type === "error" &&
		"reason" in error &&
		"cause" in error
	);
}

const MAX_ERROR_CAUSE_DEPTH = 10;

function nonEmptyMessage(value: unknown): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function getErrorMessage(
	error: unknown,
	seen: Set<unknown> = new Set(),
	depth = 0
): string | undefined {
	if (
		error === undefined ||
		error === null ||
		seen.has(error) ||
		depth >= MAX_ERROR_CAUSE_DEPTH
	) {
		return undefined;
	}
	if (typeof error === "string") {
		return nonEmptyMessage(error);
	}
	seen.add(error);

	// Preserve curated `UserError` messages instead of replacing them with a
	// lower-level transport or Node cause (such as `TypeError("fetch failed")`,
	// `TimeoutError`, or a dual-stack `AggregateError` with an empty message).
	// When a `UserError` wraps another `UserError` (e.g. `requireAuth()` attaching
	// `ErrorAuthServerUnreachable` on `cause`), combine both distinct messages.
	if (error instanceof UserError) {
		const ownMessage = nonEmptyMessage(error.message);
		if (!ownMessage) {
			return getErrorMessage(error.cause, seen, depth + 1);
		}
		const causeMessage =
			error.cause instanceof UserError
				? getErrorMessage(error.cause, seen, depth + 1)
				: undefined;
		if (causeMessage && !ownMessage.includes(causeMessage)) {
			return `${ownMessage} ${causeMessage}`;
		}
		return ownMessage;
	}

	if (error instanceof AggregateError) {
		const ownMessage = nonEmptyMessage(error.message);
		if (ownMessage) {
			return ownMessage;
		}
		const aggregateMessages = [
			...new Set(
				error.errors
					.map((entry) => getErrorMessage(entry, new Set(seen), depth + 1))
					.filter((entry): entry is string => entry !== undefined)
			),
		];
		if (aggregateMessages.length > 0) {
			return aggregateMessages.join(", ");
		}
		return getErrorMessage(error.cause, seen, depth + 1);
	}

	if (error instanceof Error) {
		return (
			getErrorMessage(error.cause, seen, depth + 1) ??
			nonEmptyMessage(error.message)
		);
	}

	if (typeof error === "object") {
		const maybeMessage = nonEmptyMessage(
			(error as { message?: unknown }).message
		);
		if (maybeMessage !== undefined || "cause" in error) {
			const maybeCause = (error as { cause?: unknown }).cause;
			return getErrorMessage(maybeCause, seen, depth + 1) ?? maybeMessage;
		}
	}

	return undefined;
}

function formatRemoteProxySessionError(error: unknown): string | undefined {
	if (isErrorEvent(error)) {
		const causeMessage = getErrorMessage(error.cause);
		return causeMessage ? `${error.reason}: ${causeMessage}` : error.reason;
	}
	return getErrorMessage(error);
}

/**
 * Walk an error's cause chain (including through error events) for a
 * {@link RemoteSessionAuthenticationError}, mirroring the original Wrangler
 * `findRemoteSessionAuthError` walk. Only this specific user error is surfaced
 * verbatim from the chain — generic API errors (which also extend
 * {@link UserError} via {@link APIError}) fall through to the wrapping logic.
 */
function findRemoteSessionAuthError(
	error: unknown,
	seen: Set<unknown> = new Set(),
	depth = 0
): RemoteSessionAuthenticationError | undefined {
	if (
		error === undefined ||
		error === null ||
		seen.has(error) ||
		depth >= MAX_ERROR_CAUSE_DEPTH
	) {
		return undefined;
	}
	seen.add(error);
	if (error instanceof RemoteSessionAuthenticationError) {
		return error;
	}
	if (isErrorEvent(error)) {
		return findRemoteSessionAuthError(error.cause, seen, depth + 1);
	}
	if (error instanceof Error) {
		return findRemoteSessionAuthError(error.cause, seen, depth + 1);
	}
	return undefined;
}

export async function startRemoteProxySession(
	bindings: StartDevWorkerInput["bindings"],
	options: StartRemoteProxySessionOptions
): Promise<RemoteProxySession> {
	for (const [name, binding] of Object.entries(bindings ?? {})) {
		if (binding.type === "flagship" && binding.app_id === undefined) {
			// cf reads `cloudflare.config.ts`, where the app ID setting is `id`
			const setting = options.cliDisplayName === "cf" ? "id" : "app_id";
			const { createFlagshipApp } = CLI_COMMANDS[options.cliDisplayName];
			throw new UserError(
				`Flagship binding "${name}" has no \`${setting}\` and has not been created, but needs to run remotely. Run \`${createFlagshipApp}\` to create an app.`,
				{ telemetryMessage: "flagship remote binding missing app_id" }
			);
		}
	}

	// The session hands its local proxy the remote connection in a control
	// message sent through an undici `dispatcher`, which Bun's `fetch()` ignores,
	// so every remote binding request would wait forever.
	if (process.versions.bun) {
		throw new UserError(
			"Remote bindings can't work under Bun, because Bun's `fetch()` ignores the undici `dispatcher` that Miniflare routes them through (https://github.com/oven-sh/bun/issues/39247). Run this using Node.js, or turn remote bindings off.",
			{ telemetryMessage: "remote proxy session under bun" }
		);
	}

	options.logger.log(chalk.dim("⎔ Establishing remote connection..."));
	initLogger(getInternalLogger(options.logger));
	const rawBindings = toRawBindings(bindings);
	const workerConfig = {
		name: options.workerName ?? randomUUID(),
		cliDisplayName: options.cliDisplayName,
		entrypointSource: remoteBindingsWorkerSource,
		compatibilityDate: "2025-04-28",
		// Keep custom error names and properties (for example Artifacts `code` and
		// `numericCode`) when errors cross from the remote binding into this worker.
		compatibilityFlags: ["enhanced_error_serialization"],
		complianceRegion: options.complianceRegion,
		bindings: rawBindings,
		auth: options.auth,
		server: { port: 0, secure: false },
	};

	let devEnv: DevEnv | undefined;
	try {
		devEnv = new DevEnv(workerConfig);
		devEnv.start();
	} catch (startWorkerError: unknown) {
		try {
			await devEnv?.teardown();
		} catch {
			// Preserve the original startup error if cleanup also fails.
		}
		if (startWorkerError instanceof UserError) {
			throw startWorkerError;
		}
		const errorMessage =
			getErrorMessage(startWorkerError) ?? String(startWorkerError);
		throw new Error(
			`Failed to start the remote proxy session, see the error details below:\n\n${errorMessage}`,
			{ cause: startWorkerError }
		);
	}

	const maybeErrorPromise = new DeferredPromise<{ error: unknown }>();
	const onStartupError = (error: unknown) => {
		maybeErrorPromise.resolve({ error });
	};
	devEnv.addListener("error", onStartupError);
	let remoteProxyConnectionString: RemoteProxyConnectionString;
	try {
		const maybeError = await Promise.race([
			maybeErrorPromise,
			devEnv.proxy.localServerReady.promise,
		]);

		if (maybeError && maybeError.error) {
			// A UserError emitted directly (e.g. the Miniflare user-error case that
			// DevEnv re-emits), and a RemoteSessionAuthenticationError found in the
			// error event's cause chain, are surfaced verbatim so callers can still
			// branch on `instanceof UserError` and the user sees a single actionable
			// message. Everything else — including generic API errors — falls through
			// to the wrapping below.
			if (maybeError.error instanceof UserError) {
				throw maybeError.error;
			}
			const authError = findRemoteSessionAuthError(maybeError.error);
			if (authError) {
				throw authError;
			}
			const details = formatRemoteProxySessionError(maybeError.error);
			throw new Error(
				details
					? `Failed to start the remote proxy session. ${details}`
					: "Failed to start the remote proxy session. There is likely additional logging output above.",
				{ cause: maybeError.error }
			);
		}

		remoteProxyConnectionString = (await devEnv.proxy.ready.promise)
			.url as RemoteProxyConnectionString;
	} catch (error) {
		try {
			await devEnv.teardown();
		} catch {
			// Preserve the original startup error if cleanup also fails.
		}
		throw error;
	} finally {
		devEnv.removeListener("error", onStartupError);
	}
	let disposePromise: Promise<void> | undefined;
	const updateBindings = async (
		newBindings: StartDevWorkerInput["bindings"]
	) => {
		const reloadComplete = events.once(devEnv, "reloadComplete");
		devEnv.update({
			...workerConfig,
			bindings: toRawBindings(newBindings),
		});
		try {
			await reloadComplete;
		} catch (errorOrEvent) {
			throw errorOrEvent instanceof Error
				? errorOrEvent
				: new Error(
						`RemoteProxySession.updateBindings failed during reload: ${
							(errorOrEvent as { reason?: string })?.reason ?? "unknown"
						}`,
						{ cause: errorOrEvent }
					);
		}
		await devEnv.proxy.runtimeMessageMutex.drained();
	};

	return {
		ready: Promise.resolve(),
		remoteProxyConnectionString,
		updateBindings,
		dispose: () => {
			// Share the same cleanup attempt across calls, even if it fails.
			disposePromise ??= devEnv.teardown();
			return disposePromise;
		},
	};
}

export type RemoteProxySession = {
	ready: Promise<void>;
	dispose(): Promise<void>;
	updateBindings: (bindings: StartDevWorkerInput["bindings"]) => Promise<void>;
	remoteProxyConnectionString: RemoteProxyConnectionString;
};

function toRawBindings(bindings: StartDevWorkerInput["bindings"]) {
	return Object.fromEntries(
		Object.entries(bindings ?? {}).map(([key, binding]) => [
			key,
			{ ...binding, raw: true },
		])
	);
}

function getInternalLogger(logger: RemoteBindingsLogger): RemoteBindingsLogger {
	if (logger.loggerLevel === "debug") {
		return logger;
	}

	const disabled = () => {};
	const loggerLevel = logger.loggerLevel === "none" ? "none" : "error";
	return {
		loggerLevel,
		debug: disabled,
		log: disabled,
		info: disabled,
		warn: disabled,
		error: loggerLevel === "none" ? disabled : logger.error.bind(logger),
		console: disabled,
	};
}
