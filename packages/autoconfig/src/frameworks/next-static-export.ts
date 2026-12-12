import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "recast/parsers/typescript";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";

/** Configures deployment of a Next.js export, including its generated 404 page. */
export function configureNextStaticExport({
	outputDir,
	packageManager,
	buildCommand,
	workerConfig,
}: ConfigurationOptions): ConfigurationResults {
	assert(
		isNextExportDirectory(outputDir),
		"Invalid Next.js static export directory"
	);
	const directoryArg = outputDir.includes(" ") ? `"${outputDir}"` : outputDir;
	const { npx } = packageManager;
	const scriptBuild = buildCommand ?? "next build";
	const standaloneBuild =
		scriptBuild === "next build" ? `${npx} next build` : scriptBuild;
	return {
		workerConfig: { assets: { notFoundHandling: "404-page" }, ...workerConfig },
		buildConfig: { assetsDirectory: outputDir },
		packageJsonScriptsOverrides: {
			deploy: `${scriptBuild} && cf deploy ${directoryArg}`,
		},
		deployCommandOverride: `${standaloneBuild} && ${npx} cf deploy ${directoryArg}`,
		versionCommandOverride: `${standaloneBuild} && ${npx} cf workers versions create ${directoryArg}`,
	};
}

/** Detects literal Next.js export settings without loading the project's configuration. */
export function getNextExportDirectory(
	projectPath: string
): string | undefined {
	for (const filename of [
		"next.config.js",
		"next.config.mjs",
		"next.config.ts",
	]) {
		let source: string;
		try {
			source = readFileSync(join(projectPath, filename), "utf8");
		} catch (error) {
			if (
				error instanceof Error &&
				"code" in error &&
				error.code === "ENOENT"
			) {
				continue;
			}
			throw error;
		}
		return parseExportDirectory(source);
	}
}

function parseExportDirectory(source: string): string | undefined {
	let body: ReturnType<typeof parse>["program"]["body"];
	try {
		body = parse(source).program.body;
	} catch {
		return;
	}
	let exported;
	let constant;
	for (const statement of body) {
		if (
			statement.type === "ImportDeclaration" ||
			statement.type === "TSInterfaceDeclaration" ||
			statement.type === "TSTypeAliasDeclaration"
		) {
			continue;
		}
		if (
			statement.type === "VariableDeclaration" &&
			statement.kind === "const" &&
			!constant
		) {
			const [declaration] = statement.declarations;
			if (
				statement.declarations.length !== 1 ||
				declaration.id.type !== "Identifier"
			) {
				return;
			}
			constant = { name: declaration.id.name, value: declaration.init };
		} else if (statement.type === "ExportDefaultDeclaration" && !exported) {
			exported = statement.declaration;
		} else if (
			!exported &&
			statement.type === "ExpressionStatement" &&
			statement.expression.type === "AssignmentExpression" &&
			statement.expression.operator === "=" &&
			statement.expression.left.type === "MemberExpression" &&
			!statement.expression.left.computed &&
			statement.expression.left.object.type === "Identifier" &&
			statement.expression.left.object.name === "module" &&
			statement.expression.left.property.type === "Identifier" &&
			statement.expression.left.property.name === "exports"
		) {
			exported = statement.expression.right;
		} else {
			return;
		}
	}
	if (
		constant &&
		exported?.type === "Identifier" &&
		exported.name === constant.name
	) {
		exported = constant.value;
	}
	while (
		exported?.type === "TSSatisfiesExpression" ||
		exported?.type === "TSAsExpression"
	) {
		exported = exported.expression;
	}
	if (exported?.type !== "ObjectExpression") {
		return;
	}
	const settings = new Map<string, string>();
	for (const property of exported.properties) {
		if (property.type === "SpreadElement" || property.computed) {
			return;
		}
		const key =
			property.key.type === "Identifier"
				? property.key.name
				: property.key.type === "StringLiteral"
					? property.key.value
					: undefined;
		if (key === "output" || key === "distDir" || key === "basePath") {
			if (
				property.type !== "ObjectProperty" ||
				property.value.type !== "StringLiteral" ||
				settings.has(key)
			) {
				return;
			}
			settings.set(key, property.value.value);
		}
	}
	const distDir = settings.get("distDir");
	if (settings.get("basePath")) {
		return;
	}
	const directory =
		distDir === undefined || distDir === ".next" ? "out" : distDir;
	if (settings.get("output") === "export" && isNextExportDirectory(directory)) {
		return directory;
	}
}

/**
 * Checks that the directory is project-relative, avoids build metadata, and can be
 * written as a single argument in a package script. Require forward slashes: Windows
 * accepts them, while POSIX treats a backslash as part of a filename.
 */
function isNextExportDirectory(directory: string): boolean {
	const relative = directory.replace(/^\.\//, "");
	const [topLevel] = relative.toLowerCase().split("/");
	return (
		topLevel !== ".cloudflare" &&
		topLevel !== ".next" &&
		/^[\w.]/.test(relative) &&
		!/[^\w. /-]/.test(relative) &&
		relative
			.split("/")
			.every(
				(part) => part.trim() === part && part !== "" && !part.endsWith(".")
			)
	);
}
