import { spawn } from "node:child_process";
import path from "node:path";
import { test } from "vitest";

// A synchronous proxy call parks Node's main thread in `Atomics.wait()` until
// workerd replies, and that same thread is the only reader of workerd's stdout
// and stderr pipes. If the Worker logs more than a pipe holds meanwhile, workerd
// blocks in `write()` and never replies. Node's event loop is stopped too, so
// the scenarios run in a child process that this test can kill.
const MINIFLARE_ENTRY = path.resolve(
	import.meta.dirname,
	"../../dist/src/index.js"
);
const HANG_TIMEOUT_MS = 20_000;

const SCRIPT = `
const { Miniflare } = require(process.env.MINIFLARE_ENTRY);
const mode = process.argv[1];
const line = "x".repeat(1000);
const worker = \`
	import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
	const line = "\${line}";
	export class Obj extends DurableObject {}
	export class Rpc extends WorkerEntrypoint {
		log(kb) { for (let i = 0; i < kb; i++) console.log(line); return "done"; }
	}
	export default {
		fetch(request, env, ctx) {
			ctx.waitUntil((async () => {
				for (let i = 0; i < 1000; i++) {
					console.log(line);
					if (i % 10 === 9) await scheduler.wait(1);
				}
			})());
			return new Response("ok");
		},
	};
\`;
(async () => {
	const mf = new Miniflare({
		workers: [{
			config: {
				name: "worker",
				compatibilityDate: "2026-12-01",
				env: {
					SELF: { type: "worker", worker: "worker", exportName: "Rpc" },
					OBJECT: { type: "durable-object", worker: "worker", exportName: "Obj" },
				},
				exports: { Obj: { type: "durable-object", storage: "sqlite" } },
				manifest: {
					mainModule: "index.mjs",
					modulesRoot: process.cwd(),
					modules: { "index.mjs": { type: "esm", contents: worker } },
				},
			},
		}],
		handleStructuredLogs() {},
	});
	const env = await mf.getBindings();
	if (mode === "rpc") {
		// One RPC call whose method logs about 1 MB
		console.log(await env.SELF.log(1000));
	} else {
		// \`idFromName()\` stays synchronous while a \`waitUntil()\` task logs about 1 MB
		await (await mf.dispatchFetch("http://localhost/")).text();
		for (let i = 0; i < 300; i++) env.OBJECT.idFromName("id-" + i);
		console.log("done");
	}
	await mf.dispose();
})();
`;

async function runScenario(mode: "rpc" | "ids"): Promise<string> {
	const child = spawn(process.execPath, ["-e", SCRIPT, mode], {
		stdio: ["ignore", "pipe", "pipe"],
		env: { ...process.env, MINIFLARE_ENTRY },
	});
	let output = "";
	child.stdout.on("data", (chunk) => (output += chunk));
	child.stderr.on("data", (chunk) => (output += chunk));
	const exited = new Promise<number | null>((resolve) =>
		child.once("exit", (code) => resolve(code))
	);
	const hung = new Promise<"hung">((resolve) =>
		setTimeout(() => resolve("hung"), HANG_TIMEOUT_MS).unref()
	);
	const result = await Promise.race([exited, hung]);
	if (result === "hung") {
		child.kill("SIGKILL");
		await exited;
		throw new Error(
			`Scenario "${mode}" hung for ${HANG_TIMEOUT_MS}ms. Output so far: ${output}`
		);
	}
	if (result !== 0) {
		throw new Error(`Scenario "${mode}" exited with ${result}: ${output}`);
	}
	return output;
}

test("an RPC call from Node returns when the Worker's logs exceed the stdout pipe", async ({
	expect,
}) => {
	expect(await runScenario("rpc")).toContain("done");
});

test("synchronous `idFromName()` calls return while a Worker's logs exceed the stdout pipe", async ({
	expect,
}) => {
	expect(await runScenario("ids")).toContain("done");
});
