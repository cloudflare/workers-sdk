/**
 * `dev` verb runtime for the `cf-wrangler` delegate entrypoint.
 *
 * Wraps wrangler's internal `startDev` — the same function `wrangler dev`
 * runs — in the experimental-flags async-local context this entrypoint
 * needs, and blocks until the dev session tears down. Argv parsing lives in
 * `src/cf-wrangler/args.ts`.
 */
import events from "node:events";
import path from "node:path";
import { createCfProfileStore } from "@cloudflare/workers-auth/cf";
import { validateDevArgs } from "../dev/args";
import { getDefaultEnvFiles, loadDotEnv } from "../dev/dev-vars";
import { startDev } from "../dev/start-dev";
import { run } from "../experimental-flags";
import { logger } from "../logger";
import { withCfAuth } from "../user";
import type { StartDevOptions } from "../dev";

/**
 * Run the dev server until it tears down (a hotkey quit in a TTY, or a
 * signal from a non-interactive parent). Mirrors `wrangler dev`'s command
 * handler and installs no signal handlers of its own, so signal handling
 * and exit codes match `wrangler dev` exactly.
 *
 * @param options Parsed development server options.
 * @returns `0` on a clean teardown.
 */
export async function runCfWranglerDev(
	options: StartDevOptions
): Promise<number> {
	// Direct callers can bypass the argv parser.
	validateDevArgs(options);
	const profile = createCfProfileStore({ logger }).resolve({
		cwd: process.cwd(),
	});
	// The cf delegate skips Wrangler's CLI dotenv middleware. Hyperdrive
	// reads process.env before Worker secrets (including .dev.vars) load.
	const envFiles = options.envFile ?? getDefaultEnvFiles(options.env);
	const env = loadDotEnv(
		envFiles.map((file) => path.resolve(file)),
		{
			includeProcessEnv: true,
			silent: true,
		}
	);
	const added: string[] = [];
	for (const [key, value] of Object.entries(env)) {
		if (
			key.startsWith("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_") &&
			process.env[key] === undefined
		) {
			process.env[key] = value;
			added.push(key);
		}
	}
	return withCfAuth(profile, async () => {
		// `startDev` reads experimental flags from async-local storage. This
		// entrypoint is single-worker and never provisions resources.
		// cloudflare.config.ts is loaded from cwd, where persistTo is resolved too.
		const devInstance = await run(
			{
				MULTIWORKER: false,
				RESOURCES_PROVISION: false,
				AUTOCREATE_RESOURCES: false,
			},
			() =>
				startDev({
					...options,
					persistTo: options.persistTo ?? ".cloudflare/state",
				})
		);

		await events.once(devInstance.devEnv, "teardown");
		await Promise.all(devInstance.secondary.map((d) => d.teardown()));
		devInstance.unregisterHotKeys?.();

		return 0;
	}).finally(() => {
		for (const key of added) {
			delete process.env[key];
		}
	});
}
