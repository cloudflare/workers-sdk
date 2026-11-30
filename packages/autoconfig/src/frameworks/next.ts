import { existsSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { parseFile } from "@cloudflare/shared-ast-primitives";
import * as recast from "recast";
import semiver from "semiver";
import { Framework } from "./framework-class";
import { getStaticPropertyName } from "./utils/vite-config";
import type { AutoConfigTarget } from "../context";
import type {
	ConfigurationOptions,
	ConfigurationResults,
	StaticSite,
} from "./framework-class";
import type { types } from "recast";

const t = recast.types.namedTypes;

/** The config files that Next.js reads, in the order it looks for them */
const CONFIG_FILES = ["next.config.js", "next.config.mjs", "next.config.ts"];

// vinext does not support Next.js versions before 16, so those projects keep using OpenNext.
// Later majors also use vinext rather than falling back to OpenNext, whose output cf does not deploy.
const VINEXT_MINIMUM_NEXT_VERSION = "16.0.0";

// `--name` requires vinext 1.2.0 or later
const VINEXT_PACKAGE = "vinext@^1.4.6";

const OPENNEXT_CONFIGURATION_DESCRIPTION =
	"Configuring project for Next.js with OpenNext by running `@opennextjs/cloudflare migrate`";
const VINEXT_CONFIGURATION_DESCRIPTION =
	"Configuring project for Next.js with vinext by running `vinext init`";

export class NextJs extends Framework {
	override findStaticSite(projectPath: string): StaticSite | undefined {
		return readStaticExport(projectPath);
	}

	async configure(
		options: ConfigurationOptions
	): Promise<ConfigurationResults> {
		// The summary displays this description after the dry run, so it names the tool that will run
		if (this.shouldUseVinext(options.target)) {
			this.configurationDescription = VINEXT_CONFIGURATION_DESCRIPTION;
			return configureWithVinext(options);
		}

		this.configurationDescription = OPENNEXT_CONFIGURATION_DESCRIPTION;
		return configureWithOpenNext(options);
	}

	configurationDescription = OPENNEXT_CONFIGURATION_DESCRIPTION;

	/**
	 * Determines whether the project should be configured with vinext rather than OpenNext.
	 *
	 * vinext builds the project with the Cloudflare Vite plugin, producing the Build Output
	 * that cf deploys, so it is used for the cf target whenever the project's Next.js version
	 * supports it.
	 *
	 * @param target The autoconfig target
	 * @returns `true` if the project should be configured with vinext
	 */
	private shouldUseVinext(target: AutoConfigTarget): boolean {
		return (
			target === "cf" &&
			semiver(this.frameworkVersion, VINEXT_MINIMUM_NEXT_VERSION) >= 0
		);
	}
}

/**
 * Reads whether the project's Next.js config sets up a static export, without running the config.
 *
 * @param projectPath The path of the project
 * @returns The folder that `next build` exports to, or `undefined` unless the config is a plain
 * object that sets `output: "export"`, and `distDir`, if any, to a string
 */
function readStaticExport(projectPath: string): StaticSite | undefined {
	const configPath = CONFIG_FILES.map((name) => join(projectPath, name)).find(
		(path) => existsSync(path)
	);
	if (configPath === undefined) {
		return undefined;
	}
	let config: types.namedTypes.ObjectExpression | undefined;
	try {
		config = findConfigObject(parseFile(configPath)?.body ?? []);
	} catch {
		return undefined;
	}

	const settings = new Map<string, unknown>();
	for (const property of config?.properties ?? []) {
		const name = getStaticPropertyName(property);
		// A spread or computed setting can set anything
		if (name === undefined) {
			return undefined;
		}
		settings.set(name, "value" in property ? property.value : undefined);
	}
	const output = settings.get("output");
	if (!t.StringLiteral.check(output) || output.value !== "export") {
		return undefined;
	}
	if (!settings.has("distDir")) {
		return { outputDir: "out" };
	}
	// With a static export, a `distDir` other than the default `.next` is the folder it exports to
	const distDir = settings.get("distDir");
	return t.StringLiteral.check(distDir)
		? { outputDir: distDir.value === ".next" ? "out" : distDir.value }
		: undefined;
}

/**
 * Finds the object that a Next.js config exports, written in place or as a variable declared in
 * the file: `export default { ... }`, `module.exports = { ... }`, or `const nextConfig = { ... }`
 * followed by either export. `as` and `satisfies` types around the object are ignored.
 *
 * @param statements The top-level statements of the config
 * @returns The object, or `undefined` if the config exports anything else
 */
function findConfigObject(
	statements: unknown[]
): types.namedTypes.ObjectExpression | undefined {
	const unwrap = (node: unknown) =>
		t.TSAsExpression.check(node) || t.TSSatisfiesExpression.check(node)
			? node.expression
			: node;
	let exported: unknown;
	for (const statement of statements) {
		if (t.ExportDefaultDeclaration.check(statement)) {
			exported = unwrap(statement.declaration);
		} else if (
			t.ExpressionStatement.check(statement) &&
			t.AssignmentExpression.check(statement.expression) &&
			t.MemberExpression.check(statement.expression.left) &&
			t.Identifier.check(statement.expression.left.object) &&
			statement.expression.left.object.name === "module" &&
			t.Identifier.check(statement.expression.left.property) &&
			statement.expression.left.property.name === "exports"
		) {
			exported = unwrap(statement.expression.right);
		}
	}
	if (t.Identifier.check(exported)) {
		const name = exported.name;
		exported = statements
			.flatMap((statement) =>
				t.VariableDeclaration.check(statement) ? statement.declarations : []
			)
			.find(
				(declarator) =>
					t.VariableDeclarator.check(declarator) &&
					t.Identifier.check(declarator.id) &&
					declarator.id.name === name
			);
		exported = t.VariableDeclarator.check(exported)
			? unwrap(exported.init)
			: undefined;
	}
	return t.ObjectExpression.check(exported) ? exported : undefined;
}

/**
 * Configures a Next.js project to run on Vite with vinext by running `vinext init`.
 *
 * @param options The configuration options
 * @returns The configuration results
 */
async function configureWithVinext({
	dryRun,
	projectPath,
	workerName,
	packageManager,
}: ConfigurationOptions): Promise<ConfigurationResults> {
	const { npx, dlx } = packageManager;

	if (!dryRun) {
		await runCommand(
			[
				...dlx,
				VINEXT_PACKAGE,
				"init",
				// `vinext init` prompts for these choices and fails in agent environments
				// when they are missing, so we pass the defaults it uses when non-interactive
				"--platform=cloudflare",
				"--cdn-cache=none",
				"--image-optimization=cloudflare-images",
				// Cloudflare only serves pre-rendered routes when using the Static Assets cache
				"--no-prerender",
				// Without `--name`, vinext derives the Worker name from package.json, ignoring the
				// name chosen during autoconfig (including `WRANGLER_CI_OVERRIDE_NAME`)
				`--name=${workerName}`,
			],
			{
				cwd: projectPath,
			}
		);
	}

	return {
		buildTool: "vite",
		// `vinext init` creates the cloudflare.config.ts file
		workerConfig: null,
		createsCloudflareConfig: true,
		buildCommandOverride: `${npx} vite build`,
	};
}

/**
 * Configures a Next.js project with OpenNext by running `@opennextjs/cloudflare migrate`.
 *
 * @param options The configuration options
 * @returns The configuration results
 */
async function configureWithOpenNext({
	dryRun,
	projectPath,
	packageManager,
	target,
}: ConfigurationOptions): Promise<ConfigurationResults> {
	const { npx, dlx } = packageManager;

	if (!dryRun) {
		await runCommand(
			[
				...dlx,
				"@opennextjs/cloudflare",
				"migrate",
				// Note: we force-install so that even if an incompatible version of
				//       Next.js is used this installation still succeeds, moving users
				//       (hopefully) in right direction (instead of failing at this step)
				"--force-install",
			],
			{
				cwd: projectPath,
			}
		);
	}

	return {
		// `@opennextjs/cloudflare migrate` creates the wrangler config file
		workerConfig: {},
		// These scripts deploy with Wrangler; cf writes its own
		packageJsonScriptsOverrides:
			target === "wrangler"
				? {
						preview:
							"opennextjs-cloudflare build && opennextjs-cloudflare preview",
						deploy:
							"opennextjs-cloudflare build && opennextjs-cloudflare deploy",
					}
				: undefined,
		buildCommandOverride: `${npx} opennextjs-cloudflare build`,
		deployCommandOverride: `${npx} opennextjs-cloudflare deploy`,
		versionCommandOverride: `${npx} opennextjs-cloudflare upload`,
	};
}
