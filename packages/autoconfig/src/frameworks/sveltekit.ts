import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { brandColor, dim } from "@cloudflare/cli-shared-helpers/colors";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { installPackages } from "@cloudflare/cli-shared-helpers/packages";
import { transformFile } from "@cloudflare/shared-ast-primitives";
import semiver from "semiver";
import { Framework } from "./framework-class";
import { getStaticPropertyName, getViteConfigPath } from "./utils/vite-config";
import type { AutoConfigContext } from "../context";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";

export class SvelteKit extends Framework {
	async configure({
		dryRun,
		packageManager,
		isWorkspaceRoot,
		projectPath,
		target,
		context,
	}: ConfigurationOptions): Promise<ConfigurationResults> {
		if (target === "cf") {
			if (!dryRun) {
				await installPackages(
					packageManager.type,
					["@sveltejs/adapter-cloudflare@^10.0.0"],
					{
						cwd: projectPath,
						dev: true,
						startText: "Installing the Cloudflare adapter",
						doneText: `${brandColor("installed")} ${dim("@sveltejs/adapter-cloudflare")}`,
						isWorkspaceRoot,
					}
				);
				useCloudflareAdapter(projectPath, context);
			}

			return {
				// The Cloudflare adapter builds with the Cloudflare Vite plugin
				buildTool: "vite",
				// The adapter sets the Worker's entrypoint and assets binding itself
				workerConfig: {},
			};
		}

		const { dlx } = packageManager;
		if (!dryRun) {
			await runCommand(
				[
					...dlx,
					"sv",
					"add",
					"--no-install",
					"--no-git-check",
					"sveltekit-adapter=adapter:cloudflare",
				],
				{
					cwd: projectPath,
					silent: true,
					startText: "Installing adapter",
					doneText: `${brandColor("installed")} ${dim(
						`via \`${dlx.join(
							" "
						)} sv add sveltekit-adapter=adapter:cloudflare\``
					)}`,
				}
			);
			writeFileSync(
				join(projectPath, "static/.assetsignore"),
				"_worker.js\n_routes.json"
			);

			// Adapter v9 manages its own entrypoint, and v10 produces cf build output.
			// These majors preserve the Wrangler entrypoint configured below.
			const adapter =
				semiver(this.frameworkVersion, "3.0.0-0") >= 0
					? "@sveltejs/adapter-cloudflare@^8"
					: "@sveltejs/adapter-cloudflare@^7";
			await installPackages(packageManager.type, [adapter], {
				cwd: projectPath,
				dev: true,
				startText: "Installing packages",
				doneText: `${brandColor("installed")}`,
				isWorkspaceRoot,
			});
		}
		return {
			buildTool: "wrangler",
			workerConfig: {
				entrypoint: ".svelte-kit/cloudflare/_worker.js",
				env: {
					ASSETS: { type: "assets" },
				},
			},
			buildConfig: { assetsDirectory: ".svelte-kit/cloudflare" },
		};
	}

	configurationDescription = 'Configuring project for SvelteKit with "sv add"';
}

/**
 * Switches a SvelteKit project to the Cloudflare adapter by changing the module that its adapter
 * is imported from, so the config keeps calling the adapter as before. SvelteKit 3 only reads its
 * config from the `sveltekit()` options in the Vite config.
 *
 * @param projectPath The path of the project
 * @param context The autoconfig context providing the logger
 */
function useCloudflareAdapter(
	projectPath: string,
	context: AutoConfigContext
): void {
	const filePath = getViteConfigPath(projectPath);
	let importsAdapter = false;
	let adapterName: string | undefined;
	const code = transformFile(filePath, {
		visitImportDeclaration(n) {
			const source = n.node.source.value;
			if (
				n.node.importKind !== "type" &&
				typeof source === "string" &&
				source.startsWith("@sveltejs/adapter-")
			) {
				n.node.source.value = "@sveltejs/adapter-cloudflare";
				importsAdapter = true;
				const local = n.node.specifiers?.find(
					(specifier) => specifier.type === "ImportDefaultSpecifier"
				)?.local;
				adapterName = local?.type === "Identifier" ? local.name : undefined;
			}
			return false;
		},
		visitCallExpression(n) {
			const [options] = n.node.arguments;
			if (
				n.node.callee.type === "Identifier" &&
				n.node.callee.name === adapterName &&
				options?.type === "ObjectExpression"
			) {
				// Adapter 10 throws for these options of earlier Cloudflare adapters
				options.properties = options.properties.filter(
					(property) =>
						!["config", "platformProxy"].includes(
							getStaticPropertyName(property) ?? ""
						)
				);
			}
			return this.traverse(n);
		},
	});
	if (!importsAdapter) {
		context.logger.warn(
			'Set `adapter` to `adapter()` in the `sveltekit()` options of your Vite config, importing `adapter` from "@sveltejs/adapter-cloudflare".'
		);
		return;
	}
	if (code !== null) {
		writeFileSync(filePath, code);
	}
}
