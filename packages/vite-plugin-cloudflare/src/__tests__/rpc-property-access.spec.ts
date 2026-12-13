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
	"rpc-property-access"
);

describe("RPC property access in Vite dev", () => {
	const roots: string[] = [];

	afterEach(() => {
		for (const root of roots.splice(0)) {
			removeDirSync(root);
		}
	});

	function createWorker(
		entry: string,
		{
			exports = ["      Rpc: { type: 'worker' },"],
			env = [
				"      RPC: bindings.worker({ worker: 'worker', exportName: 'Rpc' }),",
			],
		}: { exports?: string[]; env?: string[] } = {}
	) {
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
				...exports,
				"    },",
				"    env: {",
				...env,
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

	test("refuses a prototype member shadowed by an instance property, as workerd does", async ({
		expect,
	}) => {
		const root = createWorker(`
import { WorkerEntrypoint } from "cloudflare:workers";

export class Rpc extends WorkerEntrypoint {
	constructor(ctx, env) {
		super(ctx, env);
		this.shadowed = () => "instance";
	}

	shadowed() {
		return "prototype";
	}

	unshadowed() {
		return "prototype";
	}
}

export default {
	async fetch(_request, env) {
		let shadowed;
		try {
			shadowed = await env.RPC.shadowed();
		} catch (e) {
			shadowed = "threw: " + e.message;
		}
		return Response.json({ shadowed, unshadowed: await env.RPC.unshadowed() });
	},
};
`);

		await withDevServer(root, async (baseUrl) => {
			const res = await fetch(baseUrl);
			const body = await res.text();
			expect(res.status, body).toBe(200);
			const result = JSON.parse(body);
			expect(result.unshadowed).toBe("prototype");
			expect(result.shadowed).toMatch(
				/^threw: The RPC receiver's instance has its own "shadowed" property/
			);
		});
	});

	test("calls an RPC method that uses a #private member on a Durable Object whose constructor returns a Proxy", async ({
		expect,
	}) => {
		const root = createWorker(
			`
import { DurableObject } from "cloudflare:workers";

class MyCounter extends DurableObject {
	#secret() {
		return "ok";
	}

	hello() {
		return this.#secret();
	}
}

export const Counter = new Proxy(MyCounter, {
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
		return Response.json({ result: await env.COUNTER.getByName("counter").hello() });
	},
};
`,
			{
				exports: [
					"      Counter: { type: 'durable-object', storage: 'sqlite' },",
				],
				env: [
					"      COUNTER: bindings.durableObject({ worker: 'worker', exportName: 'Counter' }),",
				],
			}
		);

		await withDevServer(root, async (baseUrl) => {
			const res = await fetch(baseUrl);
			const body = await res.text();
			expect(res.status, body).toBe(200);
			expect(JSON.parse(body)).toEqual({ result: "ok" });
		});
	});

	test("calls a method returned by a Proxy trap without inspecting its properties", async ({
		expect,
	}) => {
		const root = createWorker(`
import { WorkerEntrypoint } from "cloudflare:workers";

class MyRpc extends WorkerEntrypoint {
	hello() {
		return "hello";
	}
}

export const Rpc = new Proxy(MyRpc, {
	construct(target, args, newTarget) {
		const instance = Reflect.construct(target, args, newTarget);
		return new Proxy(instance, {
			get(target, key) {
				const value = Reflect.get(target, key);
				if (typeof value !== "function") {
					return value;
				}
				// A callable whose properties (\`bind\`, \`name\`, \`length\`, ...) can't be read.
				return new Proxy(value, {
					apply(fn, _thisArg, args) {
						return "wrapped " + Reflect.apply(fn, target, args);
					},
					get(_fn, key) {
						throw new Error("Unexpected read of " + String(key));
					},
					getOwnPropertyDescriptor(_fn, key) {
						throw new Error("Unexpected read of " + String(key));
					},
				});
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
			expect(JSON.parse(body)).toEqual({ result: "wrapped hello" });
		});
	});
});
