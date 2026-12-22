import assert from "node:assert";
import childProcess from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import url from "node:url";

const __filename = url.fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function* walkTsConfigs(rootPath) {
	for (const entry of await fs.readdir(rootPath, { withFileTypes: true })) {
		if (entry.name === "node_modules") continue;
		const filePath = path.join(rootPath, entry.name);
		if (entry.isDirectory()) yield* walkTsConfigs(filePath);
		else if (entry.name === "tsconfig.json") yield filePath;
	}
}

const tsconfigPaths = [];
for await (const tsconfigPath of walkTsConfigs(__dirname)) {
	tsconfigPaths.push(path.relative(__dirname, tsconfigPath));
}

// `--list` prints the projects for the repository-wide type check, which checks
// them together with every other package's projects.
if (process.argv.includes("--list")) {
	console.log(tsconfigPaths.join("\n"));
} else {
	assert(
		process.env.PATH?.includes(path.join(__dirname, "node_modules/.bin")),
		"Expected `tsc-all.mjs` to be run with `pnpm check:type`"
	);
	// tsrs spreads the projects across cores itself.
	const result = childProcess.spawnSync(
		"tsrs",
		["-b", "--noEmit", ...tsconfigPaths],
		{ cwd: __dirname, shell: true, stdio: "inherit" }
	);
	process.exitCode = result.status ?? 1;
}
