import assert from "node:assert";
import path from "node:path";
import { getDetailsForAutoConfig, runAutoConfig } from "@cloudflare/autoconfig";
import { fileExists, filterByFileRestrictions } from "../files";
import type { Codemod, CodemodContext } from "../types";
import type {
	AutoConfigContext,
	AutoConfigOptions,
	MigrationResult,
} from "@cloudflare/autoconfig";

export type { MigrationFollowUp } from "@cloudflare/autoconfig";
export type WranglerToCfMigrationResult = MigrationResult;

export interface WranglerToCfMigrationOptions {
	/**
	 * The bundler for a Worker whose framework setup doesn't require one. Defaults to Vite when
	 * the project declares `@cloudflare/vite-plugin`, otherwise Wrangler.
	 */
	bundler?: AutoConfigOptions["bundler"];
	/** Whether to report the changes without writing them */
	dryRun?: boolean;
	/** Whether to install the packages the migrated project needs and run project setup */
	installDependencies?: boolean;
}

/**
 * Runs setup without a terminal, as `cf migrate` does in CI: each question takes its
 * non-interactive answer, and output goes to stderr.
 *
 * @returns The context for autoconfig
 */
function createAutoConfigContext(): AutoConfigContext {
	return {
		logger: {
			log: console.error,
			info: console.error,
			warn: console.error,
			error: console.error,
			debug: () => {},
		},
		dialogs: {
			confirm: async (_text, options) =>
				options?.fallbackValue ?? options?.defaultValue ?? true,
			prompt: async () => {
				throw new Error("The wrangler-to-cf codemod cannot ask for input.");
			},
			select: async () => {
				throw new Error("The wrangler-to-cf codemod cannot ask for input.");
			},
		},
		runCommand: async () => {
			throw new Error(
				"The wrangler-to-cf codemod doesn't run project commands."
			);
		},
		isNonInteractiveOrCI: () => true,
	};
}

/**
 * Migrates one exact Wrangler configuration file to the new cf configuration, by setting up
 * its project for cf the same way `cf migrate` does.
 *
 * @param configPath Path to a Wrangler JSON, JSONC, or TOML configuration file.
 * @param options Optional bundler, dry-run and installation choices.
 *
 * @returns The migrated files and any follow-up work left for the caller.
 */
export async function migrateWranglerToCf(
	configPath: string,
	options: WranglerToCfMigrationOptions = {}
): Promise<WranglerToCfMigrationResult> {
	const wranglerConfigPath = path.resolve(configPath);
	const projectPath = path.dirname(wranglerConfigPath);
	const context = createAutoConfigContext();
	const details = await getDetailsForAutoConfig({
		projectPath,
		wranglerConfigPath,
		target: "cf",
		context,
	});
	if (details.configured) {
		throw new Error(
			`Cannot migrate because ${path.join(projectPath, "cloudflare.config.ts")} already exists. Inspect and finish the existing migration; it will not be overwritten.`
		);
	}

	const { wranglerMigration } = await runAutoConfig(details, {
		target: "cf",
		context,
		dryRun: options.dryRun,
		runBuild: false,
		bundler: options.bundler,
		enableTargetCliInstallation: options.installDependencies,
	});
	assert(
		wranglerMigration,
		"Setup unexpectedly didn't migrate the Wrangler config"
	);
	return wranglerMigration;
}

const DEFAULT_CONFIG_FILES = [
	"wrangler.json",
	"wrangler.jsonc",
	"wrangler.toml",
] as const;

async function getConfigPath(context: CodemodContext): Promise<string> {
	if (context.configPath) {
		return path.resolve(context.cwd, context.configPath);
	}

	const candidates = DEFAULT_CONFIG_FILES.map((fileName) =>
		path.join(context.cwd, fileName)
	);
	const existingCandidates = (
		await Promise.all(
			candidates.map(async (candidate) => ({
				candidate,
				exists: await fileExists(candidate),
			}))
		)
	)
		.filter(({ exists }) => exists)
		.map(({ candidate }) => candidate);

	if (existingCandidates.length === 1) {
		return existingCandidates[0];
	}
	if (existingCandidates.length === 0) {
		throw new Error(
			`No Wrangler config found in ${context.cwd}. Pass --config with the exact config path.`
		);
	}

	throw new Error(
		`Multiple Wrangler configs found in ${context.cwd}. Pass --config with the exact config path.`
	);
}

export const wranglerToCfCodemod: Codemod = {
	name: "wrangler-to-cf",
	aliases: ["wrangler to cf"],
	description: `Migrate a Wrangler configuration to the cf configuration format`,
	managesGitWorktreeSafety: true,
	run: async (context) => {
		const configPath = await getConfigPath(context);
		const [includedConfigPath] = await filterByFileRestrictions(context, [
			configPath,
		]);
		if (!includedConfigPath) {
			return {
				changedFiles: [],
				message: `${path
					.relative(context.cwd, configPath)
					.split(path.sep)
					.join(path.posix.sep)} does not match any --files pattern.`,
				status: "skipped",
			};
		}

		const result = await migrateWranglerToCf(includedConfigPath, {
			bundler: context.bundler,
			dryRun: context.dryRun,
			installDependencies: context.installDependencies,
		});

		return {
			...result,
			changedFiles: result.changedFiles.map((filePath) =>
				path
					.relative(
						context.cwd,
						path.join(path.dirname(includedConfigPath), filePath)
					)
					.split(path.sep)
					.join(path.posix.sep)
			),
		};
	},
};
