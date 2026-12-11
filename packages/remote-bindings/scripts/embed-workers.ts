import path from "node:path";
import { build } from "esbuild";

const WORKER_PREFIX = "\0worker:";
const templatesDir = path.resolve(import.meta.dirname, "../templates");

export function embedWorkersPlugin(templateRoot = templatesDir) {
	return {
		name: "embed-workers",
		resolveId(id: string) {
			if (!id.startsWith("worker:")) {
				return;
			}
			return `${WORKER_PREFIX}${id.slice("worker:".length)}`;
		},
		async load(this: { addWatchFile: (file: string) => void }, id: string) {
			if (!id.startsWith(WORKER_PREFIX)) {
				return;
			}
			const absWorkingDir = process.cwd();
			const result = await build({
				entryPoints: [
					path.resolve(templateRoot, `${id.slice(WORKER_PREFIX.length)}.ts`),
				],
				absWorkingDir,
				platform: "node",
				conditions: ["workerd", "worker", "browser"],
				format: "esm",
				target: "esnext",
				bundle: true,
				metafile: true,
				write: false,
				external: ["cloudflare:email", "cloudflare:workers"],
			});
			// The outer build only sees a string. Register the files read by esbuild
			// so edits to a template or any of its imports invalidate that string.
			for (const input of Object.keys(result.metafile.inputs)) {
				this.addWatchFile(path.resolve(absWorkingDir, input));
			}
			const source = result.outputFiles[0]?.text;
			if (source === undefined) {
				throw new Error(`Failed to bundle Worker ${id}`);
			}
			return `export default ${JSON.stringify(source)};`;
		},
	};
}
