import assert from "node:assert";
import childProcess from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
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

assert(
	process.env.PATH?.includes(path.join(__dirname, "node_modules/.bin")),
	"Expected `tsc-all.mjs` to be run with `pnpm check:type`"
);

const tsconfigPaths = [];
for await (const tsconfigPath of walkTsConfigs(__dirname)) {
	tsconfigPaths.push(tsconfigPath);
}

// Each `tsc` process uses one core, so check one project per core. Output is
// buffered per project so that parallel runs do not interleave.
function check(tsconfigPath) {
	return new Promise((resolve) => {
		const child = childProcess.spawn("tsc", ["-p", tsconfigPath], {
			cwd: __dirname,
			shell: true,
		});
		let output = "";
		child.stdout.on("data", (chunk) => (output += chunk));
		child.stderr.on("data", (chunk) => (output += chunk));
		child.on("close", (status) => {
			console.log(`Checking ${path.relative(__dirname, tsconfigPath)}...`);
			process.stdout.write(output);
			if (status !== 0) process.exitCode = 1;
			resolve();
		});
	});
}

let nextIndex = 0;
async function checkRemaining() {
	while (nextIndex < tsconfigPaths.length) {
		await check(tsconfigPaths[nextIndex++]);
	}
}
await Promise.all(
	Array.from({ length: os.availableParallelism() }, checkRemaining)
);
