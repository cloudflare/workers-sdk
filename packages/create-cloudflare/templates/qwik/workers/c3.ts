import { endSection } from "@cloudflare/cli-shared-helpers";
import { brandColor } from "@cloudflare/cli-shared-helpers/colors";
import {
	quoteShellArgs,
	runCommand,
} from "@cloudflare/cli-shared-helpers/command";
import { spinner } from "@cloudflare/cli-shared-helpers/interactive";
import { transformFile } from "@cloudflare/shared-ast-primitives";
import { runFrameworkGenerator } from "frameworks/index";
import { loadTemplateSnippets } from "helpers/codemod";
import { usesTypescript, writeFile } from "helpers/files";
import { detectPackageManager } from "helpers/packageManagers";
import * as recast from "recast";
import type { TemplateConfig } from "../../../src/templates";
import type { C3Context } from "types";

const { npm, npx, name } = detectPackageManager();

const generate = async (ctx: C3Context) => {
	await runFrameworkGenerator(ctx, ["playground", ctx.project.name]);
};

const configure = async (ctx: C3Context) => {
	// Add the workers integration
	// For some reason `pnpx qwik add` fails for qwik so we use `pnpm qwik add` instead.
	const cmd = [
		name === "pnpm" ? npm : npx,
		"qwik",
		"add",
		"cloudflare-workers",
		"--skipConfirmation=true",
	];
	endSection(`Running ${quoteShellArgs(cmd)}`);
	await runCommand(cmd);

	addBindingsProxy(ctx);
};

const addBindingsProxy = (ctx: C3Context) => {
	// Qwik only has a typescript template atm.
	// This check is an extra precaution
	if (!usesTypescript(ctx)) {
		return;
	}

	const s = spinner();
	s.start("Updating `vite.config.ts`");

	const snippets = loadTemplateSnippets(ctx);
	const b = recast.types.builders;

	const code = transformFile("vite.config.ts", {
		// Insert the env declaration after the last import (but before the rest of the body)
		visitProgram: function (n) {
			const lastImportIndex = n.node.body.findLastIndex(
				(t) => t.type === "ImportDeclaration"
			);
			const lastImport = n.get("body", lastImportIndex);
			lastImport.insertAfter(...snippets.getPlatformProxyTs);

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
		writeFile("vite.config.ts", code);
	}

	s.stop(`${brandColor("updated")} \`vite.config.ts\``);
};

const config: TemplateConfig = {
	configVersion: 1,
	id: "qwik",
	frameworkCli: "create-qwik",
	displayName: "Qwik",
	platform: "workers",
	languages: ["ts"],
	copyFiles: {
		path: "./templates",
	},
	path: "templates/qwik/workers",
	generate,
	configure,
	transformPackageJson: async () => ({
		devDependencies: {
			// Match Qwik's adapter: newer Workers types require a newer TypeScript
			// than Qwik's starter provides.
			// Keep the range in sync with packages/autoconfig/src/frameworks/qwik.ts.
			"@cloudflare/workers-types": "^4.20251228.0",
		},
		scripts: {
			deploy: `${npm} run build && wrangler deploy`,
			preview: `${npm} run build && wrangler dev`,
			"cf-typegen": `wrangler types`,
		},
	}),
	devScript: "dev",
	deployScript: "deploy",
	previewScript: "preview",
	workersTypes: "installed",
};
export default config;
