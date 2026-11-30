import { join } from "node:path";
import { logRaw, updateStatus } from "@cloudflare/cli-shared-helpers";
import { blue } from "@cloudflare/cli-shared-helpers/colors";
import {
	mergeObjectProperties,
	transformFile,
} from "@cloudflare/shared-ast-primitives";
import { runFrameworkGenerator } from "frameworks/index";
import { getWorkerdCompatibilityDate } from "helpers/compatDate";
import { usesTypescript } from "helpers/files";
import { readJSONWithComments, writeJSONWithComments } from "helpers/json";
import { detectPackageManager } from "helpers/packageManagers";
import * as recast from "recast";
import type { TemplateConfig } from "../../src/templates";
import type { C3Context } from "types";

const { npm } = detectPackageManager();

const generate = async (ctx: C3Context) => {
	const additionalArgs = ctx.args.additionalArgs ?? [];
	const delimiterIndex = additionalArgs.indexOf("--");
	const options =
		delimiterIndex === -1
			? additionalArgs
			: additionalArgs.slice(0, delimiterIndex);
	if (
		options.some(
			(arg, index, args) =>
				arg === "--server=nestjs" ||
				(arg === "--server" && args[index + 1] === "nestjs")
		)
	) {
		throw new Error(
			"C3 requires the Nitro server for Analog on Cloudflare Workers. Remove --server=nestjs or use --server=nitro."
		);
	}

	await runFrameworkGenerator(ctx, [
		ctx.project.name,
		"--template=latest",
		// Analog's npm Vite overrides can fail as deps shift; remove once fixed upstream.
		...(npm === "npm" ? ["--skipViteOverrides"] : []),
	]);
	logRaw("");
};

const configure = async (ctx: C3Context) => {
	const filePath = `vite.config.${usesTypescript(ctx) ? "ts" : "js"}`;

	const compatDate = getWorkerdCompatibilityDate();

	updateStatus(`Updating configuration in ${blue(filePath)}`);

	let configuredNitro = false;
	let staticSite = false;
	transformFile(filePath, {
		visitCallExpression: function (call) {
			const { callee, arguments: args } = call.node;
			if (callee.type !== "Identifier" || callee.name !== "nitro") {
				return this.traverse(call);
			}

			const builders = recast.types.builders;
			const options = [
				builders.objectProperty(
					builders.identifier("preset"),
					builders.stringLiteral("cloudflare_module")
				),
				builders.objectProperty(
					builders.identifier("compatibilityDate"),
					builders.stringLiteral(compatDate)
				),
			];

			if (args.length === 0) {
				args.push(builders.objectExpression(options));
			} else if (args[0]?.type === "ObjectExpression") {
				staticSite = args[0].properties.some(
					(property) =>
						property.type === "ObjectProperty" &&
						((property.key.type === "Identifier" &&
							!property.computed &&
							property.key.name === "static") ||
							(property.key.type === "StringLiteral" &&
								property.key.value === "static")) &&
						property.value.type === "BooleanLiteral" &&
						property.value.value
				);
				mergeObjectProperties(args[0], options);
			} else {
				throw new Error(
					`Cannot configure Analog for Cloudflare Workers: expected nitro() in ${filePath} to receive an object literal or no arguments.`
				);
			}

			configuredNitro = true;
			return false;
		},
	});
	if (!configuredNitro) {
		throw new Error(
			`Cannot configure Analog for Cloudflare Workers: no nitro() call found in ${filePath}.`
		);
	}
	if (staticSite) {
		const configPath = join(ctx.project.path, "wrangler.jsonc");
		const config = readJSONWithComments(configPath);
		delete config.main;
		if (
			config.assets &&
			typeof config.assets === "object" &&
			!Array.isArray(config.assets)
		) {
			delete config.assets.binding;
		}
		writeJSONWithComments(configPath, config);
	}
};

const config: TemplateConfig = {
	configVersion: 1,
	id: "analog",
	frameworkCli: "create-analog",
	displayName: "Analog",
	platform: "workers",
	languages: ["ts"],
	copyFiles: {
		path: "./templates",
	},
	path: "templates/analog",
	generate,
	configure,
	transformPackageJson: async () => ({
		scripts: {
			preview: `${npm} run build && wrangler dev`,
			deploy: `${npm} run build && wrangler deploy`,
			"cf-typegen": `wrangler types`,
		},
	}),
	devScript: "dev",
	deployScript: "deploy",
	previewScript: "preview",
};
export default config;
