import { lstat, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
	COMPLIANCE_REGION_CONFIG_UNKNOWN,
	FatalError,
	removeDir,
	UserError,
} from "@cloudflare/workers-utils";
import { NonZeroExitError, x } from "tinyexec";
import { fetchResult } from "./cfetch";
import { fetchWorkerDefinitionFromDash } from "./cfetch/internal";
import { createCommand } from "./core/create-command";
import { logger } from "./logger";
import { readMetricsConfig } from "./metrics/metrics-config";
import { getPackageManager, NpmPackageManager } from "./package-manager";
import { requireAuth } from "./user";
import { createBatches } from "./utils/create-batches";
import { downloadWorkerConfig } from "./utils/download-worker-config";
import { isWorkerNotFoundError } from "./utils/worker-not-found-error";
import type { RawConfig } from "@cloudflare/workers-utils/config";
import type { ReadableStream } from "node:stream/web";

export const init = createCommand({
	metadata: {
		description: "📥 Download an existing Worker for local development",
		owner: "Workers: Authoring and Testing",
		status: "stable",
		category: "Compute & AI",
	},
	args: {
		name: {
			describe: "The name of your worker",
			type: "string",
			hidden: true,
		},
		yes: {
			describe: 'Answer "yes" to prompts when importing a Worker',
			type: "boolean",
			alias: "y",
		},
		"delegate-c3": {
			describe: "Delegate dashboard imports to Create Cloudflare v2",
			type: "boolean",
			alias: "c3",
			hidden: true,
			default: true,
		},
		"from-dash": {
			describe:
				"The name of the Worker you wish to download from the Cloudflare dashboard for local development.",
			type: "string",
			requiresArg: true,
		},
	},
	behaviour: {
		provideConfig: false,
		suggestSkillsAfterHandler: true,
	},
	positionalArgs: ["name"],
	async handler(args) {
		if (!args.fromDash) {
			throw new UserError(
				"To create a standalone Worker, run `cf init my-worker`.\n" +
					"Get started: https://developers.cloudflare.com/cf/get-started/first-worker/\n" +
					"For framework-based apps, see https://developers.cloudflare.com/workers/framework-guides/\n" +
					"To download an existing Worker, run `wrangler init --from-dash <worker>`.",
				{ telemetryMessage: "init missing from dash" }
			);
		}

		if (args.delegateC3) {
			await importWithC3(args.fromDash, args.yes ?? false);
			return;
		}

		const accountId = await requireAuth({});
		try {
			await fetchResult(
				// `wrangler init` is not run from within a Workers project, so there will be no config file to define the compliance region.
				COMPLIANCE_REGION_CONFIG_UNKNOWN,
				`/accounts/${accountId}/workers/workers/${args.fromDash}`
			);
		} catch (err) {
			if (isWorkerNotFoundError(err)) {
				throw new UserError(
					"wrangler couldn't find a Worker with that name in your account.\nRun `wrangler whoami` to confirm you're logged into the correct account.",
					{
						telemetryMessage: "init from dash worker not found",
					}
				);
			}
			throw err;
		}

		const creationDir = path.join(process.cwd(), args.fromDash);

		const { modules, directories, config } = await downloadWorker(
			accountId,
			args.fromDash
		);

		try {
			await mkdir(creationDir, { recursive: true });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
				throw error;
			}
		}
		if (!(await lstat(creationDir)).isDirectory()) {
			throw new UserError("Choose a real directory for the Worker import.", {
				telemetryMessage: "init from dash invalid destination",
			});
		}
		const configPath = path.join(creationDir, "wrangler.jsonc");
		for (const configFile of [
			"wrangler.jsonc",
			"wrangler.json",
			"wrangler.toml",
		]) {
			try {
				await lstat(path.join(creationDir, configFile));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") {
					continue;
				}
				throw error;
			}
			throw new UserError(
				`The Worker import cannot proceed because ${configFile} already exists.`,
				{
					telemetryMessage: "init from dash config already exists",
				}
			);
		}
		const sourceDir = path.join(creationDir, "src");
		try {
			await mkdir(sourceDir);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") {
				throw new UserError("The Worker import requires a new src directory.", {
					telemetryMessage: "init from dash source directory already exists",
				});
			}
			throw error;
		}

		config.name = args.fromDash;

		try {
			for (const directory of directories) {
				await mkdir(path.join(sourceDir, directory)).catch((error) => {
					throw dashboardPathWriteError(error, directory);
				});
			}
			// writeFile in small batches (of 10) to not exhaust system file descriptors
			for (const files of createBatches([...modules], 10)) {
				const results = await Promise.allSettled(
					files.map(async ([relativePath, file]) => {
						try {
							await writeFile(
								path.join(sourceDir, relativePath),
								file.stream() as ReadableStream,
								{ flag: "wx" }
							);
						} catch (error) {
							throw dashboardPathWriteError(error, relativePath);
						}
					})
				);
				const failure = results.find((result) => result.status === "rejected");
				if (failure) {
					throw failure.reason;
				}
			}
			await writeFile(configPath, JSON.stringify(config, null, 2), {
				flag: "wx",
			});
		} catch (error) {
			await removeDir(sourceDir);
			throw error;
		}
	},
});

async function importWithC3(workerName: string, yes: boolean) {
	let packageManager = await getPackageManager();
	if (packageManager.type === "yarn") {
		const { stdout: version } = await x("yarn", ["--version"], {
			nodePath: false,
		});
		if (version.trim().startsWith("1.")) {
			packageManager = NpmPackageManager;
		}
	}

	const [command, ...runnerArgs] = packageManager.dlx;
	const commandArgs = [
		...runnerArgs,
		...(packageManager.type === "npm" ? [...(yes ? ["-y"] : []), "--"] : []),
		"create-cloudflare@^2",
	];
	const displayCommand = `\`${[command, ...commandArgs].join(" ")}\``;
	logger.log(`🌀 Running ${displayCommand} to download an existing Worker...`);

	try {
		const childProcess = x(
			command,
			[
				...commandArgs,
				workerName,
				"--existing-script",
				workerName,
				"--no-auto-update",
				...(yes ? ["--wrangler-defaults"] : []),
			],
			{
				nodeOptions: {
					stdio: ["inherit", "pipe", "pipe"],
					...(readMetricsConfig().permission?.enabled === false && {
						env: { CREATE_CLOUDFLARE_TELEMETRY_DISABLED: "1" },
					}),
				},
				throwOnError: true,
				nodePath: false,
			}
		);
		childProcess.process?.stdout?.pipe(process.stdout);
		childProcess.process?.stderr?.pipe(process.stderr);
		const { exitCode } = await childProcess;
		if (exitCode === undefined) {
			throw new Error(
				`${displayCommand} was terminated by ${childProcess.process?.signalCode ?? "a signal"}`
			);
		}
	} catch (error) {
		if (error instanceof NonZeroExitError) {
			throw new Error(
				`${displayCommand} failed with exit code ${error.exitCode ?? "unknown"}`,
				{ cause: error }
			);
		}
		throw error;
	}
}

export async function downloadWorker(accountId: string, workerName: string) {
	const { entrypoint, parts } = await fetchWorkerDefinitionFromDash(
		COMPLIANCE_REGION_CONFIG_UNKNOWN,
		`/accounts/${accountId}/workers/scripts/${workerName}/content/v2`
	);

	const config = await downloadWorkerConfig(
		COMPLIANCE_REGION_CONFIG_UNKNOWN,
		workerName,
		entrypoint,
		accountId,
		true,
		true
	);

	if (config.assets) {
		throw new FatalError(
			"`wrangler init --from-dash` is not yet supported for Workers with Assets",
			{ telemetryMessage: "init from dash assets unsupported" }
		);
	}

	return { ...planDashboardFiles(entrypoint, parts, config), config };
}

function dashboardPathConflict(relativePath: string) {
	return new UserError(
		`Conflicting Worker module paths at ${JSON.stringify(relativePath)}.`,
		{ telemetryMessage: "init from dash conflicting module paths" }
	);
}

function dashboardPathWriteError(error: unknown, relativePath: string) {
	return (error as NodeJS.ErrnoException).code === "EEXIST"
		? dashboardPathConflict(relativePath)
		: error;
}

function dashboardModulePath(name: string): string {
	const normalized = name.replace(/^\.\//, "");
	if (
		normalized
			.split("/")
			.some(
				(segment) =>
					!segment ||
					/[<>:"\\|?*]/.test(segment) ||
					Array.from(segment).some(
						(character) => character.charCodeAt(0) < 32
					) ||
					/[. ]$/.test(segment) ||
					/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment)
			)
	) {
		throw new UserError(
			`Invalid Worker module path ${JSON.stringify(name)}. Imports require paths that are portable across operating systems.`,
			{ telemetryMessage: "init from dash invalid module path" }
		);
	}
	return normalized;
}

/**
 * Plans an import under `src/`, rewriting the config's entrypoint and file binding paths.
 *
 * @returns Downloaded files by relative path and the parent directories to create.
 */
function planDashboardFiles(
	entrypoint: string,
	parts: { key?: string; file: File }[],
	config: RawConfig
) {
	const partsByKey = Map.groupBy(parts, ({ key }) => key);
	const bindingFiles = new Map<string, string>();
	const modules = new Map<string, File>();
	for (const field of ["wasm_modules", "text_blobs", "data_blobs"] as const) {
		const mappedBindings: [string, string][] = [];
		for (const [binding, key] of Object.entries(config[field] ?? {})) {
			const candidates =
				typeof key === "string" && key !== "" ? partsByKey.get(key) : undefined;
			if (!candidates) {
				logger.warn(
					`Skipping ${field} binding ${JSON.stringify(binding)}: the download did not include its file. Add the binding and its file manually.`
				);
				continue;
			}
			if (candidates.length !== 1) {
				throw new UserError(
					`The download included multiple files for ${field} binding ${JSON.stringify(binding)}.`,
					{ telemetryMessage: "init from dash ambiguous binding file" }
				);
			}
			let name = bindingFiles.get(key);
			if (name === undefined) {
				name = `.wrangler-import/part-${bindingFiles.size + 1}`;
				bindingFiles.set(key, name);
			}
			mappedBindings.push([binding, `src/${name}`]);
		}
		config[field] =
			mappedBindings.length > 0
				? Object.fromEntries(mappedBindings)
				: undefined;
	}

	const directories = new Set<string>();
	for (const { key, file } of parts) {
		const bindingFile = key === undefined ? undefined : bindingFiles.get(key);
		const name = bindingFile ?? dashboardModulePath(file.name);
		const segments = name.split("/");
		for (let count = 1; count < segments.length; count++) {
			const prefix = segments.slice(0, count).join("/");
			if (modules.has(prefix)) {
				throw dashboardPathConflict(prefix);
			}
			directories.add(prefix);
		}
		if (modules.has(name) || directories.has(name)) {
			throw dashboardPathConflict(name);
		}
		modules.set(name, file);
	}
	const main = dashboardModulePath(entrypoint);
	if (!modules.has(main) || [...bindingFiles.values()].includes(main)) {
		throw new UserError(
			`Missing Worker entrypoint ${JSON.stringify(entrypoint)}.`,
			{
				telemetryMessage: "init from dash missing entrypoint",
			}
		);
	}
	config.main = `src/${main}`;
	return { modules, directories };
}
