/**
 * Describes a supported package manager and its associated CLI commands
 * and lock file conventions.
 */
export interface PackageManager {
	/** The package manager identifier. */
	type: "npm" | "yarn" | "pnpm" | "bun" | "nub";
	/** The command used to execute packages (e.g. `npx`, `pnpm`, `bunx`). */
	npx: string;
	/** The command segments used to download and execute packages (e.g. `["npx"]`, `["pnpm", "dlx"]`). */
	dlx: string[];
	/** The command segments used to run a program installed in the project, skipping a `package.json` script of the same name where possible (e.g. `["npx"]`, `["pnpm", "exec"]`). */
	exec: string[];
	/** Lock file names produced by this package manager. */
	lockFiles: string[];
}

/**
 * Manage packages using npm.
 */
export const NpmPackageManager = {
	type: "npm",
	npx: "npx",
	dlx: ["npx"],
	exec: ["npx"],
	lockFiles: ["package-lock.json"],
} as const satisfies PackageManager;

/**
 * Manage packages using pnpm.
 */
export const PnpmPackageManager = {
	type: "pnpm",
	npx: "pnpm",
	lockFiles: ["pnpm-lock.yaml"],
	dlx: ["pnpm", "dlx"],
	exec: ["pnpm", "exec"],
} as const satisfies PackageManager;

/**
 * Manage packages using yarn.
 */
export const YarnPackageManager = {
	type: "yarn",
	npx: "yarn",
	dlx: ["yarn", "dlx"],
	// Yarn 1's `yarn exec` can't start the installed `.cmd` programs on Windows, so keep
	// `yarn <name>`, even though it runs a `package.json` script of the same name first
	exec: ["yarn"],
	lockFiles: ["yarn.lock"],
} as const satisfies PackageManager;

/**
 * Manage packages using bun.
 */
export const BunPackageManager = {
	type: "bun",
	npx: "bunx",
	dlx: ["bunx"],
	exec: ["bunx"],
	lockFiles: ["bun.lockb", "bun.lock"],
} as const satisfies PackageManager;

/**
 * Manage packages using nub.
 */
export const NubPackageManager = {
	type: "nub",
	npx: "nubx",
	dlx: ["nubx"],
	exec: ["nubx"],
	lockFiles: ["nub.lock"],
} as const satisfies PackageManager;
