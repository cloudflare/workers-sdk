import assert from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type Scripts = Record<string, string | undefined>;

/**
 * List the tsconfig files that a package script type-checks, following the
 * other scripts it runs. Each package's `check:type` and `type:tests` scripts
 * stay the source of truth for the repository-wide check. A command this
 * doesn't recognize throws instead of being skipped, so no project goes
 * unchecked.
 *
 * @param dir Absolute path of the package.
 * @param scripts The package's `scripts`.
 * @param scriptName The script to read.
 * @returns Absolute tsconfig paths.
 */
export function getScriptProjects(
	dir: string,
	scripts: Scripts,
	scriptName: string
): string[] {
	const command = scripts[scriptName];
	if (command === undefined) {
		return [];
	}
	return command
		.split("&&")
		.map((part) => part.trim())
		.flatMap((part) => getCommandProjects(dir, scripts, part));
}

function getCommandProjects(
	dir: string,
	scripts: Scripts,
	part: string
): string[] {
	const [command, ...args] = part.split(/\s+/);
	if (command === "tsrs") {
		return getTsrsProjects(dir, args, part);
	}
	// The repository-wide check runs `turbo typegen` before tsrs.
	if (part === "pnpm run typegen") {
		return [];
	}
	if (command === "pnpm" && args[0] === "run" && args.length === 2) {
		assert(scripts[args[1]], `${dir}: "${part}" runs a missing script`);
		return getScriptProjects(dir, scripts, args[1]);
	}
	if (part === "node tsc-all.mjs") {
		return execFileSync(process.execPath, ["tsc-all.mjs", "--list"], {
			cwd: dir,
			encoding: "utf8",
		})
			.trim()
			.split(/\r?\n/)
			.map((tsconfig) => path.join(dir, tsconfig));
	}
	const npmWorkspaces = part.match(/^npm run (\S+) --workspaces$/);
	if (npmWorkspaces) {
		return getNpmWorkspaceDirs(dir).flatMap((workspaceDir) =>
			getScriptProjects(
				workspaceDir,
				readScripts(workspaceDir),
				npmWorkspaces[1]
			)
		);
	}
	throw new Error(
		`${dir}: can't tell which projects "${part}" type-checks. Use \`tsrs\`, \`pnpm run typegen\`, or another script in the same package.`
	);
}

function getTsrsProjects(dir: string, args: string[], part: string): string[] {
	const projects: string[] = [];
	for (let i = 0; i < args.length; i++) {
		if (args[i] === "-p" || args[i] === "--project") {
			projects.push(args[++i]);
		} else if (["-b", "--build", "--noEmit"].includes(args[i])) {
			continue;
		} else if (args[i].startsWith("-")) {
			throw new Error(`${dir}: unsupported tsrs option in "${part}"`);
		} else {
			projects.push(args[i]);
		}
	}
	return (projects.length > 0 ? projects : ["."]).map((project) =>
		project.endsWith(".json")
			? path.join(dir, project)
			: path.join(dir, project, "tsconfig.json")
	);
}

function readPackageJson(dir: string): {
	scripts?: Scripts;
	workspaces?: string[];
} {
	return JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
}

function readScripts(dir: string): Scripts {
	return readPackageJson(dir).scripts ?? {};
}

function getNpmWorkspaceDirs(dir: string): string[] {
	return (readPackageJson(dir).workspaces ?? []).flatMap((pattern) => {
		assert(
			pattern.endsWith("/*"),
			`${dir}: unsupported workspace "${pattern}"`
		);
		const parent = path.join(dir, pattern.slice(0, -2));
		return readdirSync(parent)
			.map((name) => path.join(parent, name))
			.filter((workspaceDir) =>
				existsSync(path.join(workspaceDir, "package.json"))
			);
	});
}

// Type-checks every package's projects with one tsrs build, which spreads them
// across cores itself. `pnpm check:type` runs `turbo build typegen` first.
if (import.meta.main) {
	const root = path.resolve(import.meta.dirname, "../..");
	const packageDirs = execFileSync(
		"pnpm",
		["-r", "list", "--depth", "-1", "--parseable"],
		{ cwd: root, encoding: "utf8", shell: process.platform === "win32" }
	)
		.trim()
		.split(/\r?\n/)
		.filter((dir) => path.resolve(dir) !== root);
	const projects = [
		...new Set(
			packageDirs.flatMap((dir) => [
				...getScriptProjects(dir, readScripts(dir), "check:type"),
				...getScriptProjects(dir, readScripts(dir), "type:tests"),
			])
		),
	];
	for (const project of projects) {
		assert(existsSync(project), `Missing type-check project ${project}`);
	}
	console.log(`Type-checking ${projects.length} projects with one tsrs build`);
	const result = spawnSync(
		process.execPath,
		[
			path.join(
				path.dirname(fileURLToPath(import.meta.resolve("tsrs/package.json"))),
				"bin/tsrs"
			),
			"-b",
			"--noEmit",
			...projects.map((project) => path.relative(root, project)),
		],
		{ cwd: root, stdio: "inherit" }
	);
	process.exitCode = result.status ?? 1;
}
