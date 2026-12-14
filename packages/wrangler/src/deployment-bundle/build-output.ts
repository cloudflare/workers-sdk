import * as fsp from "node:fs/promises";
import * as path from "node:path";
import {
	getWorkerBundleDir,
	writeAssets,
	writeWorkerConfig,
} from "@cloudflare/build-output-utils";
import { createAssetsCopyFilter, UserError } from "@cloudflare/workers-utils";
import { setWasmSourceMappingUrl } from "./wasm-source-mapping-url";
import type {
	ModuleType,
	ParsedWorkerConfig,
	ParsedBuildOutputWorkerConfig,
} from "@cloudflare/config";
import type { WorkerBuildResult } from "@cloudflare/deploy-helpers";
import type { AssetsOptions, CfModuleType } from "@cloudflare/workers-utils";

interface WriteWorkerOutputArgs {
	root: string;
	workerConfig: ParsedWorkerConfig;
	buildResult: WorkerBuildResult | undefined;
	assetsOptions: AssetsOptions | undefined;
}

/**
 * Write the Worker's `.cloudflare/output/v1/workers/default/` directory
 * tree from an in-memory `WorkerBuildResult` and `AssetsOptions`.
 */
export async function writeWorkerOutput({
	root,
	workerConfig,
	buildResult,
	assetsOptions,
}: WriteWorkerOutputArgs): Promise<void> {
	if (buildResult === undefined && assetsOptions === undefined) {
		throw new UserError(
			"Cannot emit build output: the Worker has no entrypoint and no assets directory.",
			{ telemetryMessage: "build output missing entrypoint and assets" }
		);
	}

	const [manifest] = await Promise.all([
		buildResult
			? writeBundle({ root, buildResult })
			: Promise.resolve(undefined),
		assetsOptions
			? writeWorkerAssets(root, assetsOptions.directory)
			: Promise.resolve(),
	]);

	await writeWorkerConfig({ root, config: workerConfig, manifest });
}

async function writeWorkerAssets(root: string, sourceDirectory: string) {
	const filter = await createAssetsCopyFilter(sourceDirectory);
	await writeAssets({ root, sourceDirectory, filter });
}

async function writeBundle({
	root,
	buildResult,
}: {
	root: string;
	buildResult: WorkerBuildResult;
}): Promise<ParsedBuildOutputWorkerConfig["manifest"]> {
	const bundleDir = getWorkerBundleDir(root);
	await fsp.mkdir(bundleDir, { recursive: true });

	const modules: NonNullable<
		ParsedBuildOutputWorkerConfig["manifest"]
	>["modules"] = {};

	// Entry module
	const entryKey = stripLeadingDotSlash(
		path.basename(buildResult.resolvedEntryPointPath)
	);
	await writeBundleFile(bundleDir, entryKey, buildResult.content);
	modules[entryKey] = { type: toManifestType(buildResult.bundleType) };

	// Additional / collected modules.
	const sourceMapNames = new Set(
		buildResult.sourceMaps?.map(({ name }) => name)
	);
	for (const module of buildResult.modules) {
		const key = stripLeadingDotSlash(module.name);
		let content: string | Uint8Array = module.content;
		// A WebAssembly module's `sourceMappingURL` section names the map the
		// toolchain wrote beside it. Point it at the copy written here, so that
		// debuggers loading the module from this directory find it.
		if (
			module.type === "compiled-wasm" &&
			typeof content !== "string" &&
			sourceMapNames.has(`${module.name}.map`)
		) {
			content = setWasmSourceMappingUrl(
				content,
				`${path.posix.basename(key)}.map`
			);
		}
		await writeBundleFile(bundleDir, key, content);
		modules[key] = {
			type: toManifestType(module.type ?? buildResult.bundleType),
		};
	}

	// Source maps. `buildResult.sourceMaps` is already gated by
	// `uploadSourceMaps` inside `buildWorker` (undefined when explicitly off) and
	// contains the main module's map plus any module maps, each named
	// `<module>.map` (e.g. `index.js.map`). `buildWorker` makes their `sources`
	// relative to their location in the bundle directory.
	for (const sourceMap of buildResult.sourceMaps ?? []) {
		const key = stripLeadingDotSlash(sourceMap.name);
		await writeBundleFile(bundleDir, key, sourceMap.content);
		modules[key] = { type: "sourcemap" };
	}

	return { type: "complete", mainModule: entryKey, modules };
}

async function writeBundleFile(
	bundleDir: string,
	key: string,
	content: string | Buffer | Uint8Array
): Promise<void> {
	const target = path.join(bundleDir, key);
	await fsp.mkdir(path.dirname(target), { recursive: true });
	await fsp.writeFile(target, content);
}

function stripLeadingDotSlash(name: string): string {
	return name.startsWith("./") ? name.slice(2) : name;
}

/**
 * Map Wrangler's internal {@link CfModuleType} to the
 * Build Output Specification's {@link ModuleType}.
 */
function toManifestType(cfType: CfModuleType): ModuleType {
	switch (cfType) {
		case "esm":
			return "esm";
		case "commonjs":
			return "cjs";
		case "compiled-wasm":
			return "wasm";
		case "text":
			return "text";
		case "buffer":
			return "data";
		case "python":
			return "python";
		case "python-requirement":
			return "python-requirement";
	}
}
