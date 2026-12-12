import { writeFileSync } from "node:fs";
import { endSection } from "@cloudflare/cli-shared-helpers";
import { brandColor } from "@cloudflare/cli-shared-helpers/colors";
import {
	quoteShellArgs,
	runCommand,
} from "@cloudflare/cli-shared-helpers/command";
import { spinner } from "@cloudflare/cli-shared-helpers/interactive";
import { installPackages } from "@cloudflare/cli-shared-helpers/packages";
import { transformFile } from "@cloudflare/shared-ast-primitives";
import * as recast from "recast";
import * as typescriptParser from "recast/parsers/typescript";
import { usesTypescript } from "../uses-typescript";
import { Framework } from "./framework-class";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";
import type { Program } from "esprima";

export class Qwik extends Framework {
	async configure({
		projectPath,
		dryRun,
		packageManager,
		isWorkspaceRoot,
		workerConfig,
	}: ConfigurationOptions): Promise<ConfigurationResults> {
		if (!dryRun) {
			// Add the workers integration
			const cmd = [
				// For some reason `pnpx qwik add` fails for qwik so we use `pnpm qwik add` instead.
				packageManager.type === "pnpm"
					? packageManager.type
					: packageManager.npx,
				"qwik",
				"add",
				"cloudflare-workers",
				"--skipConfirmation=true",
			];
			endSection(`Running ${quoteShellArgs(cmd)}`);
			await runCommand(cmd);

			// Qwik's starter uses TypeScript 5.4, which cannot compile Workers
			// types v5. Reinstall the adapter's compatible types after setup.
			// Keep the range in sync with packages/create-cloudflare/templates/qwik/workers/c3.ts.
			await installPackages(
				packageManager.type,
				["@cloudflare/workers-types@^4.20251228.0"],
				{ cwd: projectPath, dev: true, isWorkspaceRoot }
			);

			addBindingsProxy(projectPath);
		}
		return {
			buildTool: "wrangler",
			workerConfig: {
				entrypoint: "./dist/_worker.js",
				compatibilityFlags: ["global_fetch_strictly_public"],
				env: {
					ASSET: { type: "assets" },
				},
				...workerConfig,
			},
			buildConfig: { assetsDirectory: "./dist" },
			packageJsonScriptsOverrides: {
				preview: `${packageManager.type} run build && wrangler dev`,
				deploy: `${packageManager.type} run build && wrangler deploy`,
			},
		};
	}

	configurationDescription =
		'Configuring project for Qwik with "qwik add cloudflare-workers"';
}

function addBindingsProxy(projectPath: string) {
	// Qwik only has a typescript template atm.
	// This check is an extra precaution
	if (!usesTypescript(projectPath)) {
		return;
	}

	const s = spinner();
	s.start("Updating `vite.config.ts`");

	const b = recast.types.builders;

	const getPlatformProxyTsAstNodes = (
		recast.parse(
			`
				let platform = {};

				if (process.env.NODE_ENV === 'development') {
					const { getPlatformProxy } = await import('wrangler');
					platform = await getPlatformProxy();
				}
			`,
			{ parser: typescriptParser }
		).program as Program
	).body;

	const code = transformFile("vite.config.ts", {
		// Insert the env declaration after the last import (but before the rest of the body)
		visitProgram: function (n) {
			const lastImportIndex = n.node.body.findLastIndex(
				(t) => t.type === "ImportDeclaration"
			);
			const lastImport = n.get("body", lastImportIndex);
			lastImport.insertAfter(...getPlatformProxyTsAstNodes);

			return this.traverse(n);
		},
		// Pass the `platform` object from the declaration to the `qwikCity` plugin
		visitCallExpression: function (n) {
			const callee = n.node.callee as recast.types.namedTypes.Identifier;
			if (callee.name !== "qwikCity") {
				return this.traverse(n);
			}

			// The config object passed to `qwikCity`
			const configArgument = n.node.arguments[0] as
				| recast.types.namedTypes.ObjectExpression
				| undefined;

			const platformPropery = b.objectProperty.from({
				key: b.identifier("platform"),
				value: b.identifier("platform"),
				shorthand: true,
			});

			if (!configArgument) {
				n.node.arguments = [b.objectExpression([platformPropery])];

				return false;
			}

			if (configArgument.type !== "ObjectExpression") {
				throw new Error("Failed to update `vite.config.ts`");
			}

			// Add the `platform` object to the object
			configArgument.properties.push(platformPropery);

			return false;
		},
	});
	if (code !== null) {
		writeFileSync("vite.config.ts", code);
	}

	s.stop(`${brandColor("updated")} \`vite.config.ts\``);
}
