export type {
	AutoConfigContext,
	AutoConfigTarget,
	AutoConfigLogger,
	AutoConfigDialogs,
} from "./context";

export {
	getDetailsForAutoConfig,
	assertCfBuildSupported,
	assertProjectCommandsAvailable,
} from "./details";
export { runAutoConfig, buildOperationsSummary } from "./run";
export { getScaffoldedAssetsIgnorePatterns } from "./assets-ignore";

export { Framework } from "./frameworks/framework-class";
export type {
	BuildConfig,
	ConfigurationOptions,
	ConfigurationResults,
	PackageJsonScriptsOverrides,
} from "./frameworks/framework-class";

export { isFrameworkSupported } from "./frameworks";

export type {
	FrameworkInfo,
	AutoConfigFrameworkPackageInfo,
} from "./frameworks";

export { displayAutoConfigDetails, confirmAutoConfigDetails } from "./details";

export {
	migrateBundler,
	migrateWranglerConfig,
} from "./wrangler-config/migrate";
export type {
	BundlerMigrationOptions,
	MigrationFollowUp,
	MigrationResult,
	WranglerConfigMigrationOptions,
} from "./wrangler-config/types";

export type {
	WranglerConfig,
	AutoConfigDetails,
	AutoConfigCommandError,
	AutoConfigDetailsForConfiguredProject,
	AutoConfigDetailsForNonConfiguredProject,
	AutoConfigOptions,
	AutoConfigSummary,
} from "./types";

export {
	AutoConfigDetectionError,
	AutoConfigFrameworkConfigurationError,
} from "./errors";

export { getInstalledPackageVersion } from "@cloudflare/workers-utils";

export { resolveInstalledPackage } from "./package-resolution";
export type { ResolvedInstalledPackage } from "./package-resolution";
