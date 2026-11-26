/**
 * This file is the main entrypoint for the CLI, which calls `main()` from `index.ts`.
 * It also re-exports the public API of the package.
 */

import process from "node:process";
import { FatalError, splitSqlQuery } from "@cloudflare/workers-utils";
import { hideBin } from "yargs/helpers";
import {
	convertConfigBindingsToStartWorkerBindings,
	DevEnv,
	getPlatformProxy,
	maybeStartOrUpdateRemoteProxySession,
	startRemoteProxySession,
	startWorker,
	unstable_dev,
	createTestHarness,
	experimental_generateTypes,
	unstable_getDevCompatibilityDate,
	unstable_getDurableObjectClassNameToUseSQLiteMap,
	unstable_getMiniflareWorkerOptions,
	unstable_getVarsForDev,
	unstable_pages,
	unstable_readConfig,
} from "./api";
import {
	PLATFORM_PROXY_REMOTE_SESSION_ARG,
	runPlatformProxyRemoteSession,
} from "./api/integrations/platform/remote-session";
import { logger } from "./logger";
import { registerOutputStreamErrorHandler } from "./output-stream-errors";
import { main } from "./index";
import type {
	Binding,
	GetPlatformProxyOptions,
	PlatformProxy,
	PlatformProxyCfProperties,
	RemoteProxySession,
	SourcelessWorkerOptions,
	StartRemoteProxySessionOptions,
	Unstable_Config,
	Unstable_DevOptions,
	Unstable_DevWorker,
	Experimental_GenerateTypesOptions,
	Experimental_GenerateTypesResult,
	Unstable_MiniflareWorkerOptions,
	Unstable_RawConfig,
	Unstable_RawEnvironment,
	TestHarnessOptions,
	WorkerHandle,
	TestHarness,
} from "./api";
import type { Logger } from "./logger";
import type { Request, Response } from "miniflare";

/**
 * The main entrypoint for the CLI.
 * main only gets called when the script is run directly, not when it's imported as a module.
 */
if (typeof vitest === "undefined" && require.main === module) {
	registerOutputStreamErrorHandler(process.stdout);
	registerOutputStreamErrorHandler(process.stderr);

	const args = hideBin(process.argv);
	if (
		process.send &&
		args.length === 1 &&
		args[0] === PLATFORM_PROXY_REMOTE_SESSION_ARG
	) {
		runPlatformProxyRemoteSession().then(
			() => process.exit(0),
			(error) => {
				logger.error(error);
				process.exit(1);
			}
		);
	} else {
		main(args).catch((e) => {
			// The logging of any error that was thrown from `main()` is handled in the `yargs.fail()` handler.
			// Here we just want to ensure that the process exits with a non-zero code.
			// We don't want to do this inside the `main()` function, since that would kill the process when running our tests.
			const exitCode = (e instanceof FatalError && e.code) || 1;
			process.exit(exitCode);
		});
	}
}

/**
 * Public API.
 */

export {
	unstable_dev,
	unstable_pages,
	DevEnv as unstable_DevEnv,
	startWorker as unstable_startWorker,
	createTestHarness,
	unstable_getVarsForDev,
	unstable_readConfig,
	experimental_generateTypes,
	unstable_getDurableObjectClassNameToUseSQLiteMap,
	// eslint-disable-next-line @typescript-eslint/no-deprecated -- re-exporting deprecated public API for backward compatibility
	unstable_getDevCompatibilityDate,
	getPlatformProxy,
	unstable_getMiniflareWorkerOptions,
};

export type {
	Unstable_DevWorker,
	Unstable_DevOptions,
	Unstable_Config,
	Unstable_RawConfig,
	Unstable_RawEnvironment,
	GetPlatformProxyOptions,
	PlatformProxy,
	PlatformProxyCfProperties,
	SourcelessWorkerOptions,
	Unstable_MiniflareWorkerOptions,
	Experimental_GenerateTypesOptions,
	Experimental_GenerateTypesResult,
	TestHarnessOptions,
	WorkerHandle,
	TestHarness,
};

export { printBindings as unstable_printBindings } from "./utils/print-bindings";
export { resolveNamedTunnel as unstable_resolveNamedTunnel } from "./tunnel/client";

// Entries for the `cf-wrangler` delegate binary (see `bin/cf-wrangler.js`),
// which calls these in-process. Not a stable public API.
export { runCfWranglerBuild } from "./cf-wrangler/build";
export { runCfWranglerDev } from "./cf-wrangler/dev";
export {
	ArgParseError,
	parseBuildArgs as parseCfWranglerBuildArgs,
	parseArgs as parseCfWranglerArgs,
} from "./cf-wrangler/args";

// Export internal APIs required by the Vitest integration as `unstable_`
/**
 * Split an SQLQuery into an array of statements
 */
export function unstable_splitSqlQuery(sql: string): string[] {
	// Wrapped, so the published types declare it rather than importing it from
	// `@cloudflare/workers-utils`, which is bundled
	return splitSqlQuery(sql);
}

export interface Unstable_ASSETSBindingsOptions {
	log: Logger;
	proxyPort?: number;
	directory?: string;
	signal?: AbortSignal;
}
async function generatePagesASSETSBinding(
	options: Unstable_ASSETSBindingsOptions
) {
	const { generateASSETSBinding } =
		await import("@cloudflare/dev-helpers/pages-assets");
	return generateASSETSBinding(options);
}

export const unstable_generateASSETSBinding =
	generatePagesASSETSBinding as unknown as (
		opts: Unstable_ASSETSBindingsOptions
	) => (request: Request) => Promise<Response>;

export {
	defaultWranglerConfig as unstable_defaultWranglerConfig,
	experimental_readRawConfig,
} from "@cloudflare/workers-utils/config";

// TODO: consider if we want to keep exporting `experimental_patchConfig` from wrangler.
//       wouldn't it be better for consumers to depend and use it directly from
//       @cloudflare/workers-utils/config instead?
export { experimental_patchConfig } from "@cloudflare/workers-utils/config";

export {
	startRemoteProxySession,
	maybeStartOrUpdateRemoteProxySession,
	convertConfigBindingsToStartWorkerBindings as unstable_convertConfigBindingsToStartWorkerBindings,
};
export type { StartRemoteProxySessionOptions, Binding, RemoteProxySession };

export { experimental_getWranglerCommands } from "./experimental-commands-api";
