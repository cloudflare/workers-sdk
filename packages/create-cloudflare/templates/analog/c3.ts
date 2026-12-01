import { join } from "node:path";
import { logRaw, updateStatus } from "@cloudflare/cli-shared-helpers";
import { blue } from "@cloudflare/cli-shared-helpers/colors";
import {
	isAnalogStaticSite,
	mergeObjectProperties,
	transformFile,
} from "@cloudflare/shared-ast-primitives";
import { runFrameworkGenerator } from "frameworks/index";
import { getWorkerdCompatibilityDate } from "helpers/compatDate";
import { usesTypescript, writeFile } from "helpers/files";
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

	const templateOptions = options.flatMap((arg, index) => {
		if (arg === "--template" || arg === "-t") {
			return [options[index + 1]];
		}
		if (arg.startsWith("--template=") || arg.startsWith("-t=")) {
			return [arg.slice(arg.indexOf("=") + 1)];
		}
		return [];
	});
	if (templateOptions.includes("angular-v21")) {
		throw new Error(
			"The Analog angular-v21 starter does not include the Nitro plugin required for Cloudflare Workers. Use --template=latest, --template=blog, --template=minimal, or --template=angular-v20."
		);
	}
	await runFrameworkGenerator(ctx, [
		ctx.project.name,
		...(templateOptions.length ? [] : ["--template=latest"]),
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
	let platformOptions: recast.types.namedTypes.ObjectExpression | undefined;
	let nitroOptions: recast.types.namedTypes.ObjectExpression | undefined;
	const code = transformFile(filePath, {
		visitCallExpression: function (call) {
			const { callee, arguments: args } = call.node;
			if (callee.type === "Identifier" && callee.name === "analog") {
				platformOptions =
					args[0]?.type === "ObjectExpression" ? args[0] : undefined;
			}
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
				nitroOptions = args[0];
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
	if (code !== null) {
		writeFile(filePath, code);
	}
	if (!configuredNitro) {
		throw new Error(
			`Cannot configure Analog for Cloudflare Workers: no nitro() call found in ${filePath}.`
		);
	}
	if (isAnalogStaticSite(platformOptions, nitroOptions)) {
		const configPath = join(ctx.project.path, "wrangler.jsonc");
		const config = readJSONWithComments(configPath);
		delete config.main;
		if (
			config.assets &&
			typeof config.assets === "object" &&
			!Array.isArray(config.assets)
		) {
			delete config.assets.binding;
			config.assets.not_found_handling = "single-page-application";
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
