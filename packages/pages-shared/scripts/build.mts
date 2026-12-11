import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";

function resolve(...segments: string[]) {
	return path.resolve(import.meta.dirname, "..", ...segments);
}

async function main() {
	try {
		// eslint-disable-next-line workers-sdk/no-direct-recursive-rm -- pages-shared does not depend on workers-utils, which provides removeDirSync
		rmSync(resolve("dist"), {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 100,
		});
	} catch {}

	console.log("Building asset-server...");
	await esbuild.build({
		entryPoints: ["asset-server/**/*"],
		format: "esm",
		bundle: true,
		sourcemap: "external",
		external: ["cloudflare:*", "node:*"],
		outdir: resolve("dist/asset-server/"),
	});

	console.log("Building metadata-generator...");
	await esbuild.build({
		entryPoints: ["metadata-generator/**/*"],
		format: "esm",
		bundle: true,
		sourcemap: "external",
		external: ["cloudflare:*", "node:*"],
		outdir: resolve("dist/metadata-generator"),
	});

	console.log("Generating types...");
	execFileSync("tsrs", ["-p", "tsconfig.build.json"], {
		stdio: "inherit",
		shell: true,
	});

	console.log("\n✅ Build completed.");
}

main()
	.then(() => process.exit(0))
	.catch((e) => {
		console.error(e);
		process.exit(1);
	});
