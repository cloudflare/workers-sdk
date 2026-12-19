import { existsSync } from "node:fs";
import path from "node:path";
import * as find from "empathic/find";
import dedent from "ts-dedent";
import { PATH_TO_DEPLOY_CONFIG } from "../constants";
import { UserError } from "../errors";
import { parseJSONC, readFileSync } from "../parse";
import type { ComputedFields, RawConfig, RedirectedRawConfig } from "./config";

export type ResolveConfigPathOptions = {
	useRedirectIfAvailable?: boolean;
	/**
	 * Whether to also look for a configuration file in parent directories of the
	 * working directory. Defaults to `true`, which is wrangler's usual behaviour.
	 * Set to `false` when a config in a parent folder must not be picked up, for
	 * example when a single folder is deployed as static assets.
	 */
	searchParentDirectories?: boolean;
};

export type ConfigPaths = {
	/** Absolute path to the actual configuration being used (possibly redirected from the user's config). */
	configPath: string | undefined;
	/** Absolute path to the user's configuration, which may not be the same as `configPath` if it was redirected. */
	userConfigPath: string | undefined;
	/** Absolute path to the deploy config path used */
	deployConfigPath: string | undefined;
	/** Was a redirected config file read? */
	redirected: boolean;
};

/**
 * Resolve the path to the configuration file, given the `config` and `script` optional command line arguments.
 * `config` takes precedence, then `script`, then we just use the cwd.
 *
 * Returns an object with two paths: `configPath` and `userConfigPath`. If defined these are absolute file paths.
 */
export function resolveWranglerConfigPath(
	{
		config,
		script,
	}: {
		config?: string;
		script?: string;
	},
	options: ResolveConfigPathOptions
): ConfigPaths {
	if (config !== undefined) {
		return {
			userConfigPath: config,
			configPath: config,
			deployConfigPath: undefined,
			redirected: false,
		};
	}

	const leafPath = script !== undefined ? path.dirname(script) : process.cwd();

	return findWranglerConfig(leafPath, options);
}

/**
 * Find the wrangler configuration file by searching up the file-system
 * from the current working directory.
 */
/**
 * Looks for a configuration file directly in `directory`, without walking up to
 * parent directories.
 */
function findConfigInDirectory(
	directory: string,
	fileName: string
): string | undefined {
	const candidate = path.resolve(directory, fileName);
	return existsSync(candidate) ? candidate : undefined;
}

export function findWranglerConfig(
	referencePath: string = process.cwd(),
	{ useRedirectIfAvailable = false, searchParentDirectories = true } = {}
): ConfigPaths {
	const userConfigPath = searchParentDirectories
		? (find.file(`wrangler.json`, { cwd: referencePath }) ??
			find.file(`wrangler.jsonc`, { cwd: referencePath }) ??
			find.file(`wrangler.toml`, { cwd: referencePath }))
		: (findConfigInDirectory(referencePath, `wrangler.json`) ??
			findConfigInDirectory(referencePath, `wrangler.jsonc`) ??
			findConfigInDirectory(referencePath, `wrangler.toml`));

	if (!useRedirectIfAvailable) {
		return {
			userConfigPath,
			configPath: userConfigPath,
			deployConfigPath: undefined,
			redirected: false,
		};
	}

	const { configPath, deployConfigPath, redirected } =
		findRedirectedWranglerConfig(referencePath, userConfigPath);

	return {
		userConfigPath,
		configPath,
		deployConfigPath,
		redirected,
	};
}

/**
 * Check whether there is a configuration file that indicates that we should redirect the user configuration.
 * @param cwd
 * @param userConfigPath
 * @returns
 */
function findRedirectedWranglerConfig(
	cwd: string,
	userConfigPath: string | undefined
): {
	configPath: string | undefined;
	deployConfigPath: string | undefined;
	redirected: boolean;
} {
	const deployConfigPath = find.file(PATH_TO_DEPLOY_CONFIG, { cwd });
	if (deployConfigPath === undefined) {
		return { configPath: userConfigPath, deployConfigPath, redirected: false };
	}

	let redirectedConfigPath: string | undefined;
	const deployConfigFile = readFileSync(deployConfigPath);
	try {
		const deployConfig = parseJSONC(deployConfigFile, deployConfigPath) as {
			configPath?: string;
		};
		redirectedConfigPath =
			deployConfig.configPath &&
			path.resolve(path.dirname(deployConfigPath), deployConfig.configPath);
	} catch (e) {
		throw new UserError(
			`Failed to parse the deploy configuration file at ${path.relative(".", deployConfigPath)}`,
			{ cause: e, telemetryMessage: false }
		);
	}
	if (!redirectedConfigPath) {
		throw new UserError(
			dedent`
			A deploy configuration file was found at "${path.relative(".", deployConfigPath)}".
			But this is not valid - the required "configPath" property was not found.
			Instead this file contains:
			\`\`\`
			${deployConfigFile}
			\`\`\`
		`,
			{ telemetryMessage: false }
		);
	}

	if (!existsSync(redirectedConfigPath)) {
		throw new UserError(
			dedent`
				There is a deploy configuration at "${path.relative(".", deployConfigPath)}".
				But the redirected configuration path it points to, "${path.relative(".", redirectedConfigPath)}", does not exist.
			`,
			{ telemetryMessage: false }
		);
	}
	if (userConfigPath) {
		const expectedDeployConfigPath = path.join(
			path.dirname(userConfigPath),
			PATH_TO_DEPLOY_CONFIG
		);
		if (expectedDeployConfigPath !== deployConfigPath) {
			throw new UserError(
				dedent`
					Found both a user configuration file at "${path.relative(".", userConfigPath)}"
					and a deploy configuration file at "${path.relative(".", deployConfigPath)}".
					But these do not share the same base path so it is not clear which should be used.

					A deploy configuration file is generated by a build tool to redirect Wrangler to the configuration it generated.
					It is only applied when it sits alongside the user configuration file, which here would be "${path.relative(".", expectedDeployConfigPath)}".

					Please either delete "${path.relative(".", deployConfigPath)}" if it is left over from a previous build,
					or try running this command from the directory containing the configuration you want to use.
					See https://developers.cloudflare.com/workers/wrangler/configuration/#generated-wrangler-configuration
				`,
				{ telemetryMessage: false }
			);
		}
	}

	return {
		configPath: redirectedConfigPath,
		deployConfigPath,
		redirected: true,
	};
}

export function isRedirectedConfig(
	config: Pick<ComputedFields, "configPath" | "userConfigPath">
): boolean {
	return (
		config.configPath !== undefined &&
		config.configPath !== config.userConfigPath
	);
}

export function isRedirectedRawConfig(
	rawConfig: RawConfig,
	configPath: string | undefined,
	userConfigPath: string | undefined
): rawConfig is RedirectedRawConfig {
	return isRedirectedConfig({ configPath, userConfigPath });
}
