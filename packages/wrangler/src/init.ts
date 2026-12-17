import { lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import path, { dirname } from "node:path";
import {
	COMPLIANCE_REGION_CONFIG_UNKNOWN,
	FatalError,
	UserError,
} from "@cloudflare/workers-utils";
import { fetchResult } from "./cfetch";
import { fetchWorkerDefinitionFromDash } from "./cfetch/internal";
import { createCommand } from "./core/create-command";
import { requireAuth } from "./user";
import { createBatches } from "./utils/create-batches";
import { downloadWorkerConfig } from "./utils/download-worker-config";
import { isWorkerNotFoundError } from "./utils/worker-not-found-error";
import type { ServiceMetadataRes } from "@cloudflare/workers-utils";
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
			describe: "Legacy option; ignored",
			type: "boolean",
			alias: "y",
			hidden: true,
		},
		"delegate-c3": {
			describe: "Legacy option; ignored",
			type: "boolean",
			alias: "c3",
			hidden: true,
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

		const { modules, config } = await downloadWorker(accountId, args.fromDash);
		try {
			await mkdir(creationDir);
		} catch (err) {
			if (!(err instanceof Error && "code" in err && err.code === "EEXIST")) {
				throw err;
			}
			if (
				!(await lstat(creationDir)).isDirectory() ||
				(await readdir(creationDir)).length > 0
			) {
				throw new UserError(
					`Cannot download into ${creationDir}: the destination must be an empty directory or not exist.`,
					{ telemetryMessage: "init from dash occupied destination" }
				);
			}
		}

		await mkdir(path.join(creationDir, "src"));

		config.main = `src/${config.main}`;
		config.name = args.fromDash;

		// writeFile in small batches (of 10) to not exhaust system file descriptors
		for (const files of createBatches(modules, 10)) {
			await Promise.all(
				files.map(async (file) => {
					const filepath = path.join(creationDir, `./src/${file.name}`);
					const directory = dirname(filepath);

					await mkdir(directory, { recursive: true });
					await writeFile(filepath, file.stream() as ReadableStream, {
						flag: "wx",
					});
				})
			);
		}

		await writeFile(
			path.join(creationDir, "wrangler.jsonc"),
			JSON.stringify(config, null, 2),
			{ flag: "wx" }
		);
	},
});

export async function downloadWorker(accountId: string, workerName: string) {
	const serviceMetadata = await fetchResult<ServiceMetadataRes>(
		COMPLIANCE_REGION_CONFIG_UNKNOWN,
		`/accounts/${accountId}/workers/services/${workerName}`
	);
	const defaultEnvironment = serviceMetadata.default_environment.environment;

	// Use the default environment, assuming it's the most up to date code.
	const { entrypoint, modules } = await fetchWorkerDefinitionFromDash(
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

	return {
		modules,
		config,
	};
}
