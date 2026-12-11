/** Build Miniflare and its embedded workerd Workers with Rolldown/Oxc. */
import { cpSync, existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { removeDir } from "@cloudflare/workers-utils/fs-helpers";
import { build, rolldown, watch as watchBuild } from "rolldown";
import { getPackage, pkgRoot } from "./common.mjs";

const watch = process.argv.includes("--watch");
const sourcemap = process.env.SOURCEMAPS !== "false";
const workersRoot = path.join(pkgRoot, "src/workers");
const zodWorkerPath = path.join(workersRoot, "shared/zod.worker.ts");
const localExplorerWorkerPath = path.join(
	workersRoot,
	"local-explorer/explorer.worker.ts"
);
const outPath = path.join(pkgRoot, "dist");
const indexEntry = path.join(pkgRoot, "src/index.ts");
const startupProxyImport = "./http/startup-proxy";
const workersSharedSentryPath = path.join(
	pkgRoot,
	"../workers-shared/utils/sentry.ts"
);
const noopSentryPath = path.join(workersRoot, "assets/sentry-noop.ts");

/** Redirect shared extension imports without changing the standalone Zod Worker. */
function workerPlugins(entry) {
	const sharedExtension = [
		"shared/index.worker.ts",
		"shared/zod.worker.ts",
	].some((file) => entry === path.join(workersRoot, file));
	const assetWorker = [
		"assets/assets.worker.ts",
		"assets/router.worker.ts",
	].some((file) => entry === path.join(workersRoot, file));
	return [
		{
			name: "workerd-extensions",
			resolveId(id, importer) {
				if (sharedExtension && /^node:(assert|buffer)$/.test(id)) {
					return {
						id: `node-internal:internal_${id.slice("node:".length)}`,
						external: true,
					};
				}
				if (id === "zod" && entry !== zodWorkerPath) {
					return { id: "miniflare:zod", external: true };
				}
				if (assetWorker && importer && /sentry(?:\.ts)?$/.test(id)) {
					const resolved = path.resolve(path.dirname(importer), id);
					if (
						resolved === workersSharedSentryPath ||
						`${resolved}.ts` === workersSharedSentryPath
					) {
						return noopSentryPath;
					}
				}
			},
		},
	];
}

/**
 * Write a standalone ESM Worker and return every input the parent should
 * watch, including files imported transitively by the Worker.
 * @param {string} entry
 * @param {string} output
 */
async function bundleWorker(entry, output) {
	const bundle = await rolldown({
		input: entry,
		platform: "node",
		resolve: { conditionNames: ["workerd", "worker", "browser"] },
		tsconfig: path.join(pkgRoot, "src/workers/tsconfig.json"),
		external: [/^(miniflare|cloudflare|workerd|node-internal):/],
		plugins: workerPlugins(entry),
		transform: {
			define:
				entry === localExplorerWorkerPath
					? {
							SPARROW_SOURCE_KEY: JSON.stringify(
								process.env.SPARROW_SOURCE_KEY ?? ""
							),
						}
					: undefined,
		},
	});
	try {
		await bundle.write({
			file: output,
			format: "esm",
			codeSplitting: false,
			sourcemap,
		});
		return await bundle.watchFiles;
	} finally {
		await bundle.close();
	}
}

/**
 * Bundle virtual Worker imports and watch every nested dependency.
 * @returns {import("rolldown").Plugin}
 */
function embedWorkersPlugin() {
	return {
		name: "embed-workers",
		async resolveId(id) {
			if (!id.startsWith("worker:")) return;
			let name = id.slice("worker:".length);
			if (!name.endsWith(".worker")) name += ".worker";
			const entry = await this.resolve(path.join(workersRoot, name));
			if (entry === null)
				throw new Error(`Unable to resolve embedded Worker ${id}`);
			return `\0worker:${entry.id}`;
		},
		async load(id) {
			if (!id.startsWith("\0worker:")) return;
			const entry = id.slice("\0worker:".length);
			const relative = path
				.relative(workersRoot, entry)
				.replace(/\.[cm]?[jt]s$/, ".js");
			const watchFiles = await bundleWorker(
				entry,
				path.join(outPath, "src/workers", relative)
			);
			for (const file of watchFiles) this.addWatchFile(file);
			return `
    import fs from "node:fs";
    import path from "node:path";
    import url from "node:url";
    let contents;
    export default function() {
     if (contents !== undefined) return contents;
     const filePath = path.join(__dirname, "workers", ${JSON.stringify(relative)});
     contents = fs.readFileSync(filePath, "utf8") + "//# sourceURL=" + url.pathToFileURL(filePath);
     return contents;
    }
   `;
		},
	};
}

// --- Local Explorer UI ---

/**
 * Copy the pre-built local-explorer-ui assets into miniflare's dist folder.
 * The explorer worker serves these files via a workerd disk service, so they
 * must be co-located with the miniflare package at runtime.
 *
 * @param {string} outPath  The miniflare dist output directory (dist/)
 * @param {string} pkgRoot  The miniflare package root
 */
function copyLocalExplorerUi(outPath, pkgRoot) {
	const localExplorerUiSrc = path.join(pkgRoot, "../local-explorer-ui/dist");

	if (existsSync(localExplorerUiSrc)) {
		const localExplorerUiDest = path.join(outPath, "local-explorer-ui");
		cpSync(localExplorerUiSrc, localExplorerUiDest, { recursive: true });
		console.log("Copied local-explorer-ui dist to", localExplorerUiDest);
	} else {
		throw new Error(
			"Expected local-explorer-ui to be at " + localExplorerUiSrc
		);
	}
}

// --- Sourcemap post-processing ---

/**
 * Patch sourcemaps so that every entry in `sourcesContent` is non-null.
 *
 * Rolldown sets `sourcesContent: true` but some upstream dependencies ship
 * their own sourcemaps that reference `.ts` source files they don't publish.
 * Rolldown follows the sourcemap chain and records those paths in `sources`,
 * but can't read the files — leaving `null` holes in `sourcesContent`.
 *
 * Consumers (Vite, Vitest, etc.) warn when they encounter sourcemaps with
 * missing sources. To avoid this, we replace null entries with an empty
 * string so the sourcemap is fully self-contained.
 *
 * See https://github.com/cloudflare/workers-sdk/issues/13555
 *
 * @param {string} outPath  The miniflare dist output directory (dist/)
 */
async function patchSourcemaps(outPath) {
	const mapFiles = [];

	// Collect all .js.map files under outPath
	async function walk(dir) {
		for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
			const fullPath = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(fullPath);
			} else if (entry.name.endsWith(".js.map")) {
				mapFiles.push(fullPath);
			}
		}
	}

	await walk(outPath);

	for (const mapFile of mapFiles) {
		const raw = await fs.readFile(mapFile, "utf8");
		const map = JSON.parse(raw);
		if (!Array.isArray(map.sourcesContent)) continue;

		let patched = false;
		for (let i = 0; i < map.sourcesContent.length; i++) {
			if (map.sourcesContent[i] == null) {
				map.sourcesContent[i] = "";
				patched = true;
			}
		}

		if (patched) {
			await fs.writeFile(mapFile, JSON.stringify(map));
		}
	}
}

/** Build the published CJS entry, fixture plugins, and lazy-loaded Workers. */
async function buildPackage() {
	const { dependencies, peerDependencies, optionalDependencies } =
		getPackage(pkgRoot);
	const runtimeDependencies = new Set([
		"miniflare",
		"esbuild",
		...Object.keys(dependencies ?? {}),
		...Object.keys(peerDependencies ?? {}),
		...Object.keys(optionalDependencies ?? {}),
	]);

	// Zod remains bundled even though the public declarations use its types.
	runtimeDependencies.delete("zod");

	/** @type {import("rolldown").RolldownOptions} */
	const options = {
		cwd: pkgRoot,
		input: {
			"src/index": "src/index.ts",
			"src/http/startup-proxy": "src/http/startup-proxy.ts",
			// Git operations run separately from synchronous binding-proxy calls.
			"src/plugins/artifacts/git-sidecar":
				"src/plugins/artifacts/git-sidecar.ts",
			"test/fixtures/unsafe-plugin/index":
				"test/fixtures/unsafe-plugin/index.ts",
			"test/fixtures/echo-plugin/index": "test/fixtures/echo-plugin/index.ts",
		},
		platform: "node",
		output: {
			dir: outPath,
			format: "cjs",
			entryFileNames: "[name].js",
			chunkFileNames: "src/[name]-[hash].js",
			assetFileNames: "src/[name][extname]",
			banner(chunk) {
				// Preserve Node 22's startup proxy before Rolldown's hoisted
				// requires load Undici, including through shared chunks.
				if (
					chunk.facadeModuleId &&
					path.normalize(chunk.facadeModuleId) === indexEntry
				) {
					return `require(${JSON.stringify(`${startupProxyImport}.js`)});`;
				}
				return "";
			},
			sourcemap,
		},
		tsconfig: path.join(pkgRoot, "tsconfig.json"),
		resolve: { mainFields: ["module", "main"] },
		moduleTypes: { ".wasm": "asset" },
		external(id) {
			const name = id.split("/", id.startsWith("@") ? 2 : 1).join("/");
			return runtimeDependencies.has(name);
		},
		plugins: [
			{
				name: "startup-proxy-entry",
				resolveId(id, importer) {
					if (
						id === startupProxyImport &&
						importer &&
						path.normalize(importer) === indexEntry
					) {
						return { id: `${startupProxyImport}.js`, external: true };
					}
				},
			},
			embedWorkersPlugin(),
			{
				name: "finalize-miniflare",
				async writeBundle() {
					copyLocalExplorerUi(outPath, pkgRoot);
					if (sourcemap) {
						await patchSourcemaps(outPath);
					}
				},
			},
		],
	};

	if (watch) {
		watchBuild(options).on("event", async (event) => {
			if (event.code === "ERROR") console.error(event.error);
			if (event.code === "BUNDLE_END" || event.code === "ERROR") {
				await event.result.close();
			}
		});
		return;
	}

	// A release build must not retain maps emitted by a development build.
	await removeDir(outPath);
	await build(options);
}

buildPackage().catch((error) => {
	console.error("Failed to build miniflare", error);
	process.exitCode = 1;
});
