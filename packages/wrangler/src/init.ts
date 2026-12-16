import { lstat, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
	COMPLIANCE_REGION_CONFIG_UNKNOWN,
	FatalError,
	getC3CommandFromEnv,
	removeDir,
	UserError,
} from "@cloudflare/workers-utils";
import { NonZeroExitError, x } from "tinyexec";
import { fetchResult } from "./cfetch";
import { fetchWorkerDefinitionFromDash } from "./cfetch/internal";
import { createCommand } from "./core/create-command";
import { logger } from "./logger";
import { readMetricsConfig } from "./metrics/metrics-config";
import { getPackageManager } from "./package-manager";
import { requireAuth } from "./user";
import { createBatches } from "./utils/create-batches";
import { downloadWorkerConfig } from "./utils/download-worker-config";
import * as shellquote from "./utils/shell-quote";
import { isWorkerNotFoundError } from "./utils/worker-not-found-error";
import type { PackageManager } from "./package-manager";
import type { ServiceMetadataRes } from "@cloudflare/workers-utils";
import type { RawConfig } from "@cloudflare/workers-utils/config";
import type { ReadableStream } from "node:stream/web";

export const init = createCommand({
	metadata: {
		description: "📥 Initialize a basic Worker",
		owner: "Workers: Authoring and Testing",
		status: "stable",
		category: "Compute & AI",
	},
	args: {
		name: {
			describe: "The name of your worker",
			type: "string",
		},
		yes: {
			describe: 'Answer "yes" to any prompts for new projects',
			type: "boolean",
			alias: "y",
		},
		"from-dash": {
			describe:
				"The name of the Worker you wish to download from the Cloudflare dashboard for local development.",
			type: "string",
			requiresArg: true,
		},
		"delegate-c3": {
			describe: "Delegate to Create Cloudflare CLI (C3)",
			type: "boolean",
			hidden: true,
			default: true,
			alias: "c3",
		},
	},
	behaviour: {
		provideConfig: false,
		suggestSkillsAfterHandler: true,
	},
	positionalArgs: ["name"],
	async handler(args) {
		const yesFlag = args.yes ?? false;

		const packageManager = await getPackageManager();

		const name = args.fromDash ?? args.name;

		const c3CommandParts = shellquote.parse(getC3CommandFromEnv());
		const c3Arguments = [
			...c3CommandParts,
			...(name ? [name] : []),
			...(yesFlag && isNpm(packageManager) ? ["-y"] : []), // --yes arg for npx
			...(isNpm(packageManager) ? ["--"] : []),
			...(args.fromDash ? ["--existing-script", args.fromDash] : []),
			...(yesFlag ? ["--wrangler-defaults"] : []),
		];
		const replacementC3Command = `\`${packageManager.type} ${c3Arguments.join(
			" "
		)}\``;

		if (args.fromDash && !args.delegateC3) {
			const accountId = await requireAuth({});
			try {
				await fetchResult<ServiceMetadataRes>(
					// `wrangler init` is not run from within a Workers project, so there will be no config file to define the compliance region.
					COMPLIANCE_REGION_CONFIG_UNKNOWN,
					`/accounts/${accountId}/workers/services/${args.fromDash}`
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

			await mkdir(creationDir, { recursive: true });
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
					throw new UserError(
						"The Worker import requires a new src directory.",
						{
							telemetryMessage:
								"init from dash source directory already exists",
						}
					);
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
					const failure = results.find(
						(result) => result.status === "rejected"
					);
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
		} else {
			logger.log(`🌀 Running ${replacementC3Command}...`);

			// if telemetry is disabled in wrangler, prevent c3 from sending metrics too
			const metricsConfig = readMetricsConfig();
			try {
				const childProcess = x(packageManager.type, c3Arguments, {
					nodeOptions: {
						// Note: we need to pipe stdout and stderr otherwise tinyexec won't
						//       capture those on the command's error, but we want it to so
						//       that they are attached to the error Sentry receives
						stdio: ["inherit", "pipe", "pipe"],
						...(metricsConfig.permission?.enabled === false && {
							env: { CREATE_CLOUDFLARE_TELEMETRY_DISABLED: "1" },
						}),
					},
					throwOnError: true,
					nodePath: false,
				});
				childProcess.process?.stdout?.pipe(process.stdout);
				childProcess.process?.stderr?.pipe(process.stderr);
				const { exitCode } = await childProcess;
				// `throwOnError` only covers non-zero exit codes, so a process that
				// was terminated by a signal would otherwise look like a success.
				if (exitCode === undefined) {
					throw new Error(
						`${replacementC3Command} was terminated by ${childProcess.process?.signalCode ?? "a signal"}`
					);
				}
			} catch (e: unknown) {
				if (e instanceof NonZeroExitError) {
					// C3 has already streamed its output to the terminal, so keep it out
					// of the message: a stable message is what lets Sentry group these
					// failures together. The captured output rides along on the cause,
					// which is what Sentry reports, allowing us to better monitor C3
					// errors.
					throw new Error(
						`${replacementC3Command} failed with exit code ${e.exitCode ?? "unknown"}`,
						{ cause: e }
					);
				}
				throw e;
			}
		}
	},
});

function isNpm(packageManager: PackageManager) {
	return packageManager.type === "npm";
}

export async function downloadWorker(accountId: string, workerName: string) {
	const serviceMetadata = await fetchResult<ServiceMetadataRes>(
		COMPLIANCE_REGION_CONFIG_UNKNOWN,
		`/accounts/${accountId}/workers/services/${workerName}`
	);
	const defaultEnvironment = serviceMetadata.default_environment.environment;

	// Use the default environment, assuming it's the most up to date code.
	const { entrypoint, parts } = await fetchWorkerDefinitionFromDash(
		COMPLIANCE_REGION_CONFIG_UNKNOWN,
		`/accounts/${accountId}/workers/services/${workerName}/environments/${defaultEnvironment}/content/v2`
	);

	const config = await downloadWorkerConfig(
		COMPLIANCE_REGION_CONFIG_UNKNOWN,
		workerName,
		defaultEnvironment,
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
		throw new UserError(`Invalid Worker module path ${JSON.stringify(name)}.`, {
			telemetryMessage: "init from dash invalid module path",
		});
	}
	return normalized;
}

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
