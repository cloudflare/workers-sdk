import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import { createServer } from "vite";
import { afterEach, describe, test } from "vitest";

const FIXTURES_ROOT = path.resolve(
	__dirname,
	"fixtures",
	"rpc-proxied-entrypoint"
);

describe("RPC to an entrypoint whose instances are Proxies in Vite dev", () => {
	const roots: string[] = [];

	afterEach(() => {
		for (const root of roots.splice(0)) {
			removeDirSync(root);
		}
	});

	function createWorker(entry: string) {
		fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
		const root = fs.realpathSync(
			fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-"))
		);
		roots.push(root);
		fs.mkdirSync(path.join(root, "src"));
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			[
				"import { bindings, defineConfig } from '@cloudflare/config';",
				"export default defineConfig({",
				"  worker: {",
				"    name: 'worker',",
				"    entrypoint: './src/index.ts',",
				"    compatibilityDate: '2026-10-19',",
				"    exports: {",
				"      Rpc: { type: 'worker' },",
				"    },",
				"    env: {",
				"      RPC: bindings.worker({ worker: 'worker', exportName: 'Rpc' }),",
				"    },",
				"  },",
				"});",
			].join("\n")
		);
		fs.writeFileSync(path.join(root, "src/index.ts"), entry);
		return root;
	}

	async function withDevServer(
		root: string,
		fn: (baseUrl: string) => Promise<void>
	) {
		const server = await createServer({
			root,
			configFile: false,
			logLevel: "silent",
			plugins: [cloudflare({ inspectorPort: false, persistState: false })],
		});

		try {
			await server.listen(0);
			const url = server.resolvedUrls?.local[0];
			assert(url, "Expected the server URL to be defined");
			await fn(url);
		} finally {
			await server.close();
		}
	}

	test("calls an RPC method that uses a #private member on an entrypoint whose constructor returns a Proxy (#17626)", async ({
		expect,
	}) => {
		const root = createWorker(`
import { WorkerEntrypoint } from "cloudflare:workers";

class MyRpc extends WorkerEntrypoint {
	#secret() {
		return "ok";
	}

	hello() {
		return this.#secret();
	}
}

// Mimics instrumentation libraries such as Sentry's \`withSentry\`, which return a
// Proxy from the constructor whose \`get\` trap binds methods to the raw target.
export const Rpc = new Proxy(MyRpc, {
	construct(target, args, newTarget) {
		const instance = Reflect.construct(target, args, newTarget);
		return new Proxy(instance, {
			get(target, key) {
				const value = Reflect.get(target, key);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
	},
});

export default {
	async fetch(_request, env) {
		return Response.json({ result: await env.RPC.hello() });
	},
};
`);

		await withDevServer(root, async (baseUrl) => {
			const res = await fetch(baseUrl);
			const body = await res.text();
			expect(res.status, body).toBe(200);
			expect(JSON.parse(body)).toEqual({ result: "ok" });
		});
	});
});
