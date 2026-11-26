import assert from "node:assert";
import { resolveCfComplianceRegion } from "@cloudflare/workers-utils/compliance";
import { resolveBindingRemote } from "@cloudflare/workers-utils/config";
import { getRemoteBindings } from "./config-bindings";
import { startRemoteProxySession } from "./start-remote-proxy-session";
import type { ConfigBindings } from "./config-bindings";
import type { RemoteBindingsLogger } from "./logger";
import type { RemoteProxySession } from "./start-remote-proxy-session";
import type { RemoteBindingsCliDisplayName } from "./utils/remote";
import type { Settings } from "@cloudflare/config";
import type {
	AsyncHook,
	Binding,
	CfAccount,
	StartDevWorkerInput,
} from "@cloudflare/workers-utils";
import type { Config } from "@cloudflare/workers-utils/config";

export function pickRemoteBindings(
	bindings: Record<string, Binding>
): Record<string, Binding> {
	return Object.fromEntries(
		Object.entries(bindings ?? {}).filter(([, binding]) =>
			resolveBindingRemote(
				binding.type,
				"remote" in binding ? binding.remote : undefined
			)
		)
	);
}

/** Remote Hyperdrive needs a connected session to set up its local TCP bridge. */
export function shouldStartRemoteProxySessionLazily(
	remoteBindings: Record<string, Binding>
): boolean {
	return !Object.values(remoteBindings).some(
		(binding) => binding.type === "hyperdrive"
	);
}

export type WorkerConfigObject = {
	/** The name of the worker. */
	name?: string;
} & (
	| {
			/** The format of the Worker's bindings. Defaults to Wrangler's. */
			target?: "wrangler";
			/** The Worker's bindings, in Wrangler's format. */
			bindings: NonNullable<StartDevWorkerInput["bindings"]>;
			/**
			 * The configured compliance region, if any. Wrangler's rules apply:
			 * `CLOUDFLARE_COMPLIANCE_REGION` is used when it's not set, and an error
			 * is reported when they differ.
			 */
			complianceRegion?: Config["compliance_region"];
	  }
	| {
			/** The format of the Worker's bindings: `cloudflare.config.ts`'s. */
			target: "cf";
			/** The Worker's bindings, as declared in `cloudflare.config.ts`. */
			env: ConfigBindings;
			/**
			 * The `complianceRegion` of `cloudflare.config.ts`, if any.
			 *
			 * It isn't `Config["compliance_region"]`, as in the Wrangler half, for
			 * two reasons: `cloudflare.config.ts` spells FedRAMP High
			 * `fedramp-high` rather than `fedramp_high`, and, as in `cf`,
			 * `CLOUDFLARE_COMPLIANCE_REGION` takes precedence over it rather than
			 * having to match it.
			 */
			complianceRegion?: Settings["complianceRegion"];
	  }
);

/** Credentials for a remote proxy session. */
export type RemoteBindingsAuth = {
	/**
	 * Resolves the account ID and API token for the session.
	 *
	 * @param options.complianceRegion The session's compliance region. For a
	 * `cloudflare.config.ts`, it's the region `resolveCfComplianceRegion`
	 * resolved; otherwise, the configured one.
	 */
	hook: (options: {
		complianceRegion: Config["compliance_region"];
	}) => CfAccount | Promise<CfAccount>;
	/**
	 * Identifies the credentials `hook` resolves, apart from the compliance
	 * region, which is compared on its own. A session is restarted when it
	 * changes. It's required because `hook` is wrapped anew on each call, so
	 * the session can't compare it.
	 */
	key: string;
};

export type RemoteProxySessionData = {
	session: RemoteProxySession;
	remoteBindings: Record<string, Binding>;
	auth?: AsyncHook<CfAccount>;
	authKey?: string;
	/** The compliance region the session was started in. */
	complianceRegion?: Config["compliance_region"];
};

export type RemoteBindingsContext = {
	cliDisplayName: RemoteBindingsCliDisplayName;
	logger: RemoteBindingsLogger;
};

/**
 * Starts or updates a remote proxy session, deferring connection when possible.
 *
 * For a `cloudflare.config.ts`, the compliance region is resolved with
 * `resolveCfComplianceRegion` once a session is needed, and that region is used
 * for its credentials, its preview and deciding whether it can be reused.
 *
 * When a new session is needed, the existing session is disposed only after
 * its replacement is ready, so it stays live if startup throws.
 */
export async function maybeStartOrUpdateRemoteProxySession(
	workerConfigObject: WorkerConfigObject,
	preExistingRemoteProxySessionData: RemoteProxySessionData | null | undefined,
	auth: RemoteBindingsAuth | AsyncHook<CfAccount>,
	context: RemoteBindingsContext,
	startSession: typeof startRemoteProxySession = startRemoteProxySession
): Promise<RemoteProxySessionData | null> {
	// The remote proxy Worker takes bindings in Wrangler's format.
	const bindings =
		workerConfigObject.target === "cf"
			? getRemoteBindings({ env: workerConfigObject.env })
			: workerConfigObject.bindings;
	const remoteBindings = pickRemoteBindings(bindings);
	if (
		Object.keys(remoteBindings).length === 0 &&
		!preExistingRemoteProxySessionData?.session
	) {
		return null;
	}
	const complianceRegion =
		workerConfigObject.target === "cf"
			? resolveCfComplianceRegion(workerConfigObject.complianceRegion)
			: workerConfigObject.complianceRegion;
	// Wrangler passes its hook alone. Other callers' hooks take the region, so
	// wrap them in one the session can call with no arguments.
	const { hook, key }: { hook: AsyncHook<CfAccount>; key?: string } =
		"hook" in auth
			? { hook: async () => auth.hook({ complianceRegion }), key: auth.key }
			: { hook: auth };
	const authSameAsBefore =
		key !== undefined ||
		preExistingRemoteProxySessionData?.authKey !== undefined
			? key === preExistingRemoteProxySessionData?.authKey
			: deepStrictEqual(hook, preExistingRemoteProxySessionData?.auth);
	const regionSameAsBefore =
		complianceRegion === preExistingRemoteProxySessionData?.complianceRegion;
	const lazy = shouldStartRemoteProxySessionLazily(remoteBindings);
	const wasLazy = shouldStartRemoteProxySessionLazily(
		preExistingRemoteProxySessionData?.remoteBindings ?? {}
	);
	let remoteProxySession = preExistingRemoteProxySessionData?.session;

	if (
		!remoteProxySession ||
		!authSameAsBefore ||
		!regionSameAsBefore ||
		lazy !== wasLazy
	) {
		const replacement = await startSession(remoteBindings, {
			workerName: workerConfigObject.name,
			complianceRegion,
			cliDisplayName: context.cliDisplayName,
			auth: hook,
			lazy,
			logger: context.logger,
		});
		await replacement.ready;
		try {
			await remoteProxySession?.dispose();
		} catch (error) {
			// Throwing now would leak the replacement and leave the caller with the
			// session it failed to dispose.
			context.logger.debug(
				"Failed to dispose the replaced remote proxy session:",
				error
			);
		}
		remoteProxySession = replacement;
	} else if (
		!deepStrictEqual(
			remoteBindings,
			preExistingRemoteProxySessionData?.remoteBindings
		)
	) {
		await remoteProxySession.updateBindings(remoteBindings);
	}

	await remoteProxySession.ready;
	return {
		session: remoteProxySession,
		remoteBindings,
		auth: hook,
		authKey: key,
		complianceRegion,
	};
}

function deepStrictEqual(source: unknown, target: unknown): boolean {
	try {
		assert.deepStrictEqual(source, target);
		return true;
	} catch {
		return false;
	}
}
