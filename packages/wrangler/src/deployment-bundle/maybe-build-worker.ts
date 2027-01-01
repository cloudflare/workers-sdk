import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { validateNodeCompatMode } from "@cloudflare/deploy-helpers";
import { logger } from "../logger";
import { isNavigatorDefined } from "../navigator-user-agent";
import { bundleWorker } from "./bundle";
import { logBuildOutput } from "./esbuild-plugins/log-build-output";
import {
	createModuleCollector,
	getWrangler1xLegacyModuleReferences,
} from "./module-collection";
import { noBundleWorker } from "./no-bundle-worker";
import { loadSourceMaps, shouldUploadSourceMaps } from "./source-maps";
import type { WorkerBuildResult } from "@cloudflare/deploy-helpers";
import type {
	CfModule,
	EphemeralDirectory,
	Entry,
} from "@cloudflare/workers-utils";
import type {
	Config,
	DurableObjectBindings,
	WorkflowBinding,
} from "@cloudflare/workers-utils/config";

/**
 * The subset of merged config/args needed to build (bundle) a Worker.
 *
 * Building now happens separately from deploy/versions-upload, so these props
 * are passed only to `buildWorker` — not to `deploy()` / `versionsUpload()`.
 */
export type BuildProps = {
	/** Merged from args.script/config.main/config.site.entry-point/config.assets. */
	entry: Entry;
	/** Merged: --name arg ?? config.name, with CI override applied. Used for the outdir README. */
	name: string | undefined;
	/** Merged: --compatibility-date arg ?? config.compatibility_date. */
	compatibilityDate: string | undefined;
	/** Merged: --compatibility-flags arg ?? config.compatibility_flags. */
	compatibilityFlags: string[];
	/**
	 * Merged: --upload-source-maps arg ?? config.upload_source_maps.
	 * `undefined` means source maps are uploaded on a best-effort basis when the
	 * Worker enables Workers Observability, and not uploaded otherwise.
	 */
	uploadSourceMaps: boolean | undefined;
	/**
	 * The `observability` settings the uploaded Worker runs with, which decide
	 * whether source maps are uploaded when `uploadSourceMaps` is `undefined`.
	 * A Preview's `previews.observability` overrides the Worker's.
	 */
	observability: Config["observability"];
	/** Merged: --jsx-factory arg || config.jsx_factory. */
	jsxFactory: string;
	/** Merged: --jsx-fragment arg || config.jsx_fragment. */
	jsxFragment: string;
	/** Merged: --tsconfig arg ?? config.tsconfig. */
	tsconfig: string | undefined;
	/** Merged: --minify arg ?? config.minify. */
	minify: boolean | undefined;
	/** Merged: !(--bundle arg ?? !config.no_bundle). */
	noBundle: boolean;
	/** Merged: { ...config.define, ...--define arg }. CLI overrides config. */
	defines: Record<string, string>;
	/** Merged: { ...config.alias, ...--alias arg }. CLI overrides config. */
	alias: Record<string, string>;
	/**
	 * Durable Object bindings for post-build class-export validation.
	 */
	doBindings: DurableObjectBindings;
	/** Workflow bindings for post-build class-export validation. */
	workflowBindings: WorkflowBinding[];
	/** Output directory for the bundled Worker. From --outdir arg or a temp directory. */
	destination: string | EphemeralDirectory;
	/** From --outdir arg. Used for the outdir README and noBundleWorker. */
	outdir: string | undefined;
	/** From --metafile arg. Deploy-only; undefined for versions upload. */
	metafile: string | boolean | undefined;
};

/**
 * Build (bundle) a Worker.
 *
 * @param options.sourceMapDirectory The directory the Worker's source maps will
 * be written to. Without it, they are prepared for upload. See
 * {@link loadSourceMaps}.
 */
export async function buildWorker(
	props: BuildProps,
	config: Config,
	{ sourceMapDirectory }: { sourceMapDirectory?: string } = {}
): Promise<WorkerBuildResult> {
	const nodejsCompatMode = validateNodeCompatMode(
		props.compatibilityDate,
		props.compatibilityFlags,
		{ noBundle: props.noBundle }
	);

	if (props.noBundle && props.minify) {
		logger.warn(
			"`--minify` and `--no-bundle` can't be used together. If you want to minify your Worker and disable Wrangler's bundling, please minify as part of your own bundling process."
		);
	}
	const {
		entry,
		noBundle,
		destination,
		uploadSourceMaps,
		observability,
		jsxFactory,
		jsxFragment,
		minify,
		compatibilityDate,
		compatibilityFlags,
	} = props;

	if (props.outdir) {
		// we're using a custom output directory,
		// so let's first ensure it exists
		mkdirSync(props.outdir, { recursive: true });
		const readmePath = path.join(props.outdir, "README.md");
		writeFileSync(
			readmePath,
			`This folder contains the built output assets for the worker "${props.name}" generated at ${new Date().toISOString()}.`
		);
	}

	if (noBundle) {
		// if we're not building, let's just copy the entry to the destination directory
		const destinationDir =
			typeof destination === "string" ? destination : destination.path;
		mkdirSync(destinationDir, { recursive: true });
		writeFileSync(
			path.join(destinationDir, path.basename(entry.file)),
			readFileSync(entry.file, "utf-8")
		);
	}

	const entryDirectory = path.dirname(entry.file);
	const moduleCollector = createModuleCollector({
		wrangler1xLegacyModuleReferences: getWrangler1xLegacyModuleReferences(
			entryDirectory,
			entry.file
		),
		entry,
		// `moduleCollector` doesn't get used when `noBundle` is set, so
		// `findAdditionalModules` always defaults to `false`
		findAdditionalModules: config.find_additional_modules ?? false,
		rules: config.rules ?? [],
		preserveFileNames: config.preserve_file_names ?? false,
	});

	const {
		modules,
		dependencies,
		resolvedEntryPointPath,
		bundleType,
		...bundle
	} = noBundle
		? await noBundleWorker(
				entry,
				config.rules ?? [],
				props.outdir,
				config.python_modules.exclude,
				config.find_additional_modules
			)
		: await bundleWorker(
				entry,
				typeof destination === "string" ? destination : destination.path,
				{
					metafile: props.metafile,
					bundle: true,
					additionalModules: [],
					moduleCollector,
					doBindings: props.doBindings,
					workflowBindings: props.workflowBindings,
					jsxFactory,
					jsxFragment,
					tsconfig: props.tsconfig,
					minify,
					keepNames: config.keep_names ?? true,
					sourcemap: uploadSourceMaps ?? true,
					nodejsCompatMode,
					compatibilityDate,
					compatibilityFlags,
					define: props.defines,
					checkFetch: false,
					alias: props.alias,
					// We want to know if the build is for development or publishing
					// This could potentially cause issues as we no longer have identical behaviour between dev and deploy?
					targetConsumer: "deploy",
					local: false,
					projectRoot: entry.projectRoot,
					defineNavigatorUserAgent: isNavigatorDefined(
						compatibilityDate,
						compatibilityFlags
					),
					plugins: [logBuildOutput(nodejsCompatMode)],

					// Pages specific options used by wrangler pages commands
					entryName: undefined,
					inject: undefined,
					isOutfile: undefined,
					external: undefined,

					// These options are dev-only
					testScheduled: undefined,
					watch: undefined,
				}
			);

	// Add modules to dependencies for size warning
	for (const module of modules) {
		const modulePath =
			module.filePath === undefined
				? module.name
				: path.relative("", module.filePath);
		const bytesInOutput =
			typeof module.content === "string"
				? Buffer.byteLength(module.content)
				: module.content.byteLength;
		dependencies[modulePath] = { bytesInOutput };
	}

	const content = readFileSync(resolvedEntryPointPath, {
		encoding: "utf-8",
	});
	const main: CfModule = {
		name: path.basename(resolvedEntryPointPath),
		filePath: resolvedEntryPointPath,
		content,
		type: bundleType,
	};
	const sourceMaps = shouldUploadSourceMaps(uploadSourceMaps, observability)
		? loadSourceMaps(main, modules, bundle, {
				strict: uploadSourceMaps === true,
				sourceMapDirectory,
			})
		: undefined;

	if (props.outdir) {
		// Additional modules are copied to `--outdir` with their JavaScript
		// source maps. Copy the source maps uploaded for WebAssembly modules
		// beside them too, so the directory shows what is uploaded.
		for (const module of modules) {
			const sourceMap = sourceMaps?.find(
				({ name }) => name === `${module.name}.map`
			);
			if (module.type === "compiled-wasm" && sourceMap) {
				writeFileSync(
					path.resolve(props.outdir, sourceMap.name),
					sourceMap.content
				);
			}
		}
	}

	return {
		modules,
		sourceMaps,
		dependencies,
		resolvedEntryPointPath,
		mainModuleName: main.name,
		bundleType,
		content,
	};
}
