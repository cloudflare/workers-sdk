import { constants, existsSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updateStatus } from "@cloudflare/cli-shared-helpers";
import { brandColor, dim } from "@cloudflare/cli-shared-helpers/colors";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { CancelError } from "@cloudflare/cli-shared-helpers/error";
import { removeDir } from "@cloudflare/workers-utils";
import { processArgument } from "helpers/args";
import { detectPackageManager } from "helpers/packageManagers";
import { chooseAccount, login } from "../../src/wrangler/accounts";
import type { TemplateConfig } from "../../src/templates";
import type { C3Context } from "types";

export async function copyExistingWorkerFiles(ctx: C3Context) {
	const { dlx } = detectPackageManager();

	if (ctx.args.existingScript === undefined) {
		ctx.args.existingScript = await processArgument(
			ctx.args,
			"existingScript",
			{
				type: "text",
				question:
					"Please specify the name of the existing worker in this account?",
				label: "worker",
				defaultValue: ctx.project.name,
			}
		);
	}

	// `wrangler init --from-dash` bails if you opt-out of creating a package.json
	// so run it (with -y) in a tempdir and copy the src files after
	const tempdir = await mkdtemp(join(tmpdir(), "c3-wrangler-init--from-dash-"));
	updateStatus("Downloading existing worker files", false);
	try {
		await runCommand(
			[
				...dlx,
				"wrangler@latest",
				"init",
				"--from-dash",
				ctx.args.existingScript,
				"-y",
				"--no-delegate-c3",
			],
			{
				silent: false,
				ignoreStdin: true,
				cwd: tempdir, // use a tempdir because we don't want all the files
				env: { CLOUDFLARE_ACCOUNT_ID: ctx.account?.id },
			}
		).catch((error) => {
			if (error instanceof CancelError) {
				throw error;
			}
			throw new Error("Failed to download existing Worker files.", {
				cause: error,
			});
		});
		await copyWorkerProject(
			join(tempdir, ctx.args.existingScript),
			ctx.project.path
		);
	} finally {
		await removeDir(tempdir);
	}
	updateStatus(
		`${brandColor("downloaded")} ${dim(
			`existing "${ctx.args.existingScript}" worker files`
		)}`
	);
}

async function copyWorkerProject(source: string, destination: string) {
	const configFiles = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"];
	const configFile = configFiles.find((name) => existsSync(join(source, name)));
	if (configFile === undefined) {
		throw new Error(
			`No wrangler configuration file found in downloaded worker. Expected one of: ${configFiles.join(", ")}`
		);
	}
	for (const name of configFiles) {
		try {
			await lstat(join(destination, name));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				continue;
			}
			throw error;
		}
		throw new Error(
			`The Worker import cannot proceed because ${name} already exists.`
		);
	}

	const destSrc = join(destination, "src");
	await mkdir(destSrc);
	try {
		await copyWorkerSources(join(source, "src"), destSrc);
		await copyFile(
			join(source, configFile),
			join(destination, configFile),
			constants.COPYFILE_EXCL
		);
	} catch (error) {
		await removeDir(destSrc);
		throw error;
	}
}

async function copyWorkerSources(source: string, destination: string) {
	for (const entry of await readdir(source, { withFileTypes: true })) {
		const sourcePath = join(source, entry.name);
		const destPath = join(destination, entry.name);
		if (entry.isDirectory()) {
			await mkdir(destPath);
			await copyWorkerSources(sourcePath, destPath);
		} else if (entry.isFile()) {
			await copyFile(sourcePath, destPath, constants.COPYFILE_EXCL);
		} else {
			throw new Error(
				`Unexpected entry in downloaded Worker: ${JSON.stringify(entry.name)}`
			);
		}
	}
}

const config: TemplateConfig = {
	configVersion: 1,
	id: "pre-existing",
	displayName: "Pre-existing Worker (from Dashboard)",
	description: "Fetch a Worker initialized from the Cloudflare dashboard.",
	platform: "workers",
	hidden: true,
	copyFiles: {
		path: "./js",
	},
	languages: ["js"],
	configure: buildConfigure({
		login,
		chooseAccount,
		copyFiles: copyExistingWorkerFiles,
	}),
};

export default config;

export interface ConfigureParams {
	login: (ctx: C3Context) => Promise<boolean>;
	chooseAccount: (ctx: C3Context) => Promise<void>;
	copyFiles: (ctx: C3Context) => Promise<void>;
}

export function buildConfigure(params: ConfigureParams) {
	return async function configure(ctx: C3Context) {
		const loginSuccess = await params.login(ctx);

		if (!loginSuccess) {
			throw new Error("Failed to login to Cloudflare");
		}

		await params.chooseAccount(ctx);
		await params.copyFiles(ctx);

		// Force no-deploy since the Worker is already deployed
		ctx.args.deploy = false;
	};
}
