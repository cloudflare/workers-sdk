import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { brandColor, dim } from "@cloudflare/cli-shared-helpers/colors";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { installPackages } from "@cloudflare/cli-shared-helpers/packages";
import semiver from "semiver";
import { Framework } from "./framework-class";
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
	}: ConfigurationOptions): Promise<ConfigurationResults> {
		if (target === "cf") {
			if (!dryRun) {
				// sv 1.10.0 is the first version whose add-on installs version 10 of the adapter
				await runCommand(
					[
						...packageManager.dlx,
						"sv@^1.10.0",
						"add",
						"--no-install",
						"--no-git-check",
						"sveltekit-adapter=adapter:cloudflare",
					],
					{
						cwd: projectPath,
						silent: true,
						startText: "Installing the Cloudflare adapter",
						doneText: `${brandColor("installed")} ${dim("@sveltejs/adapter-cloudflare")}`,
					}
				);
				await installPackages(packageManager.type, [], {
					cwd: projectPath,
					startText: "Installing packages",
					doneText: `${brandColor("installed")}`,
					isWorkspaceRoot,
				});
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
