import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadAndParseConfig } from "@cloudflare/config";
import { maybeStartOrUpdateRemoteProxySession } from "@cloudflare/remote-bindings";
import { removeDir } from "@cloudflare/workers-utils";
import { loadDevVars, loadEnv } from "@cloudflare/workers-utils/local-env";
import { Miniflare, resolveLocalBindings } from "miniflare";
import { getRemoteBindingsAuth } from "./auth";
import { CacheStorage } from "./caches";
import { ExecutionContext } from "./execution-context";
import type { ParsedWorkerConfig } from "@cloudflare/config";
import type { RemoteBindingsLogger } from "@cloudflare/remote-bindings";

export type { CacheStorage } from "./caches";
export type { ExecutionContext } from "./execution-context";

/** Options for {@link getPlatformProxy} */
export type GetPlatformProxyOptions = {
	/**
	 * The path of the project's `cloudflare.config.ts`.
	 * Defaults to `cloudflare.config.ts` in the current working directory.
	 */
	configPath?: string;
	/** The mode `cloudflare.config.ts` is evaluated in. Defaults to `development`. */
	mode?: string;
	/**
	 * Whether and where to persist the bindings' data, as the Cloudflare Vite plugin's
	 * `persistState` option does, so both see the same data. Data is stored in a `v3`
	 * directory under `path`, which defaults to `.cloudflare/state` in the project directory.
	 */
	persistState?: boolean | { path: string };
	/**
	 * Whether bindings configured with `dev.remote` connect to the real resources on your
	 * account. Defaults to `true`.
	 */
	remoteBindings?: boolean;
};

/** The platform returned by {@link getPlatformProxy} */
export type PlatformProxy<
	Env = Record<string, unknown>,
	CfProperties extends Record<string, unknown> = Record<string, unknown>,
> = {
	/** The Worker's bindings */
	env: Env;
	/** The `cf` properties of an incoming request */
	cf: CfProperties;
	/** Stand-in for the `ctx` object a Worker receives; its methods do nothing */
	ctx: ExecutionContext;
	/** Stand-in for the Workers `caches` global; it caches nothing */
	caches: CacheStorage;
	/** Stops the runtime the proxy started */
	dispose: () => Promise<void>;
};

const remoteBindingsLogger: RemoteBindingsLogger = {
	loggerLevel: "log",
	debug: (...args) => console.debug(...args),
	log: (...args) => console.log(...args),
	info: (...args) => console.info(...args),
	warn: (...args) => console.warn(...args),
	error: (...args) => console.error(...args),
	console(method, ...args) {
		Reflect.apply(console[method], console, args);
	},
};

/**
 * Gives code running in Node.js during local development, such as a framework's dev server,
 * the bindings declared in the project's `cloudflare.config.ts`, emulated with Miniflare.
 *
 * @param options Where to find `cloudflare.config.ts`, and how to emulate its bindings
 * @returns The Worker's bindings, together with `cf`, `ctx` and `caches`
 */
export async function getPlatformProxy<
	Env = Record<string, unknown>,
	CfProperties extends Record<string, unknown> = Record<string, unknown>,
>(
	options: GetPlatformProxyOptions = {}
): Promise<PlatformProxy<Env, CfProperties>> {
	const {
		mode = "development",
		persistState = true,
		remoteBindings = true,
	} = options;
	const configPath = path.resolve(options.configPath ?? "cloudflare.config.ts");
	const configFile = path.basename(configPath);
	if (!existsSync(configPath)) {
		throw new Error(`Could not find \`${configFile}\` at ${configPath}.`);
	}
	// Throws a `ConfigValidationError`, with a message ready to show, if the config is invalid
	const { config } = await loadAndParseConfig(configPath, {
		isPreview: false,
		mode,
	});
	const { worker } = config;
	if (worker === undefined) {
		throw new Error(
			`\`${configFile}\` must define a Worker using the \`worker\` property.`
		);
	}
	const root = path.dirname(configPath);

	// Secrets come from the same files as in the Cloudflare Vite plugin
	const [localEnv, devVars] = await Promise.all([
		loadEnv(root, mode),
		loadDevVars(root, mode),
	]);
	const env = resolveLocalBindings(getEmulatedBindings(worker), {
		workerName: worker.name,
		localEnv: localEnv.values,
		devVars,
		mode,
		remoteBindings,
		logger: console,
	});
	const remoteProxySession = remoteBindings
		? await maybeStartOrUpdateRemoteProxySession(
				{
					name: worker.name,
					target: "cf",
					env: worker.env,
					complianceRegion: config.complianceRegion,
				},
				null,
				getRemoteBindingsAuth(root, config.accountId, remoteBindingsLogger),
				{ cliDisplayName: "cf", logger: remoteBindingsLogger }
			)
		: null;
	// An empty directory, so the assets binding answers every request with a 404 rather than
	// serving files that may differ from the ones the dev server serves
	const assetsDirectory = Object.values(env).some(
		(binding) => binding.type === "assets"
	)
		? await mkdtemp(path.join(os.tmpdir(), "platform-proxy-assets-"))
		: undefined;

	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: worker.name,
					compatibilityDate: worker.compatibilityDate,
					compatibilityFlags: worker.compatibilityFlags,
					env,
					assets:
						assetsDirectory === undefined
							? undefined
							: { directory: assetsDirectory },
					// The proxy only provides bindings, so it runs none of the Worker's own code
					manifest: {
						mainModule: "index.mjs",
						modules: {
							"index.mjs": { type: "esm", contents: "export default {};" },
						},
					},
				},
				dev: {
					// Keep the empty Worker out of the dev registry, where it would shadow the real one
					unsafeRegisterWorker: false,
					remoteProxyConnectionString:
						remoteProxySession?.session.remoteProxyConnectionString,
				},
			},
		],
		resourcePersistencePath:
			persistState === false
				? undefined
				: path.resolve(
						root,
						typeof persistState === "object"
							? persistState.path
							: ".cloudflare/state",
						"v3"
					),
	});
	const dispose = async () => {
		try {
			// Rethrows the error if the runtime failed to start
			await mf.dispose();
		} finally {
			await remoteProxySession?.session.dispose();
			if (assetsDirectory !== undefined) {
				await removeDir(assetsDirectory);
			}
		}
	};

	let bindings: Env;
	let cf: Record<string, unknown>;
	try {
		bindings = await mf.getBindings<Env>();
		cf = await mf.getCf();
	} catch (error) {
		await dispose();
		throw error;
	}
	deepFreeze(cf);

	return {
		env: bindings,
		cf: cf as CfProperties,
		ctx: new ExecutionContext(),
		caches: new CacheStorage(),
		dispose,
	};
}

/**
 * Picks the bindings the proxy can emulate, and warns about the ones it leaves out.
 *
 * @param worker The Worker configuration from `cloudflare.config.ts`
 * @returns The bindings to emulate
 */
function getEmulatedBindings(
	worker: ParsedWorkerConfig
): NonNullable<ParsedWorkerConfig["env"]> {
	const env: NonNullable<ParsedWorkerConfig["env"]> = {};

	for (const [name, binding] of Object.entries(worker.env ?? {})) {
		if (
			(binding.type === "durable-object" ||
				binding.type === "workflow" ||
				binding.type === "worker") &&
			binding.worker === worker.name
		) {
			console.warn(
				`The platform proxy leaves out the \`${name}\` binding: it refers to this Worker's own code, which the platform proxy doesn't run.`
			);
		} else {
			env[name] = binding;
		}
	}

	return env;
}

/**
 * Freezes an object and every object it contains.
 *
 * @param obj The object to freeze
 */
function deepFreeze(obj: Record<string | number | symbol, unknown>): void {
	Object.freeze(obj);
	for (const value of Object.values(obj)) {
		if (
			value !== null &&
			typeof value === "object" &&
			!Object.isFrozen(value)
		) {
			deepFreeze(value as Record<string | number | symbol, unknown>);
		}
	}
}
