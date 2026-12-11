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
	"durable-object-on-hibernate"
);

describe("Durable Object [onHibernate] in Vite dev", () => {
	const roots: string[] = [];

	afterEach(() => {
		for (const root of roots.splice(0)) {
			removeDirSync(root);
		}
	});

	function createWorker(options: {
		compatibilityFlags?: string[];
		entry: string;
	}) {
		fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
		const root = fs.realpathSync(
			fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-"))
		);
		roots.push(root);
		fs.mkdirSync(path.join(root, "src"));
		const flagsLine = options.compatibilityFlags
			? `    compatibilityFlags: ${JSON.stringify(options.compatibilityFlags)},`
			: "";
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			[
				"import { bindings, defineConfig } from '@cloudflare/config';",
				"export default defineConfig({",
				"  worker: {",
				"    name: 'worker',",
				"    entrypoint: './src/index.ts',",
				"    compatibilityDate: '2026-10-19',",
				flagsLine,
				"    exports: {",
				"      Checkpoint: { type: 'durable-object', storage: 'sqlite' },",
				"      ShadowedCall: { type: 'durable-object', storage: 'sqlite' },",
				"      ThrowingRead: { type: 'durable-object', storage: 'sqlite' },",
				"      Plain: { type: 'durable-object', storage: 'sqlite' },",
				"    },",
				"    env: {",
				"      CHECKPOINT: bindings.durableObject({ worker: 'worker', exportName: 'Checkpoint' }),",
				"      SHADOWED_CALL: bindings.durableObject({ worker: 'worker', exportName: 'ShadowedCall' }),",
				"      THROWING_READ: bindings.durableObject({ worker: 'worker', exportName: 'ThrowingRead' }),",
				"      PLAIN: bindings.durableObject({ worker: 'worker', exportName: 'Plain' }),",
				"    },",
				"  },",
				"});",
			].join("\n")
		);
		fs.writeFileSync(path.join(root, "src/index.ts"), options.entry);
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
			environments: {
				ssr: {
					resolve: {
						builtins: ["workerd:unsafe"],
					},
				},
			},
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

	test("forwards [onHibernate] on eviction, preserves read-once semantics, and handles shadowed .call", async ({
		expect,
	}) => {
		const root = createWorker({
			compatibilityFlags: ["experimental", "unsafe_module"],
			entry: `
import { onHibernate } from "cloudflare:durable-objects";
import { DurableObject } from "cloudflare:workers";
import unsafe from "workerd:unsafe";

export class Checkpoint extends DurableObject {
	pending = 0;

	increment(n) {
		this.pending += n;
		return this.pending;
	}

	replaceHook() {
		this[onHibernate] = () => {
			this.ctx.storage.kv.put("replaced", true);
		};
	}

	onHibernate() {
		return "rpc-method";
	}

	[onHibernate](info) {
		this.ctx.storage.kv.put("saved", this.pending);
		this.ctx.storage.kv.put("reason", info.reason);
		this.ctx.storage.kv.put("replaced", false);
	}

	getState() {
		return {
			saved: this.ctx.storage.kv.get("saved") ?? 0,
			reason: this.ctx.storage.kv.get("reason"),
			replaced: this.ctx.storage.kv.get("replaced") ?? false,
			pending: this.pending,
		};
	}
}

const shadowedHook = function (info) {
	this.ctx.storage.kv.put("reason", info.reason);
};
shadowedHook.call = () => {
	throw new Error("should not invoke .call property");
};

export class ShadowedCall extends DurableObject {
	getReason() {
		return this.ctx.storage.kv.get("reason");
	}
}
ShadowedCall.prototype[onHibernate] = shadowedHook;

let throwingReadConstructions = 0;
let throwingReadGetterCalls = 0;

export class ThrowingRead extends DurableObject {
	hits = 0;

	constructor(ctx, env) {
		super(ctx, env);
		throwingReadConstructions++;
	}

	get [onHibernate]() {
		throwingReadGetterCalls++;
		throw new Error("onHibernate getter failed");
	}

	hit() {
		return {
			constructions: throwingReadConstructions,
			getterCalls: throwingReadGetterCalls,
			hits: ++this.hits,
		};
	}
}

export class Plain extends DurableObject {
	inMemory = 0;

	ping() {
		return ++this.inMemory;
	}
}

export default {
	async fetch(request, env) {
		const path = new URL(request.url).pathname;
		if (path === "/checkpoint") {
			const stub = env.CHECKPOINT.getByName("cp");
			const rpc = await stub.onHibernate();
			const inc = await stub.increment(5);
			await stub.replaceHook();
			await unsafe.evict(stub);
			const state = await stub.getState();
			return Response.json({ rpc, inc, state });
		}
		if (path === "/shadowed") {
			const stub = env.SHADOWED_CALL.getByName("sc");
			const before = await stub.getReason();
			await unsafe.evict(stub);
			const after = await stub.getReason();
			return Response.json({ before, after });
		}
		if (path === "/throwing-read") {
			const stub = env.THROWING_READ.getByName("tr");
			const first = await stub.hit();
			const second = await stub.hit();
			await unsafe.evict(stub);
			const afterEvict = await stub.hit();
			return Response.json({ first, second, afterEvict });
		}
		if (path === "/plain") {
			const stub = env.PLAIN.getByName("pl");
			const before = await stub.ping();
			await unsafe.evict(stub);
			const after = await stub.ping();
			return Response.json({ before, after });
		}
		return new Response("not found", { status: 404 });
	},
};
`,
		});

		await withDevServer(root, async (baseUrl) => {
			const cpRes = await fetch(new URL("/checkpoint", baseUrl));
			expect(cpRes.status).toBe(200);
			expect(await cpRes.json()).toEqual({
				rpc: "rpc-method",
				inc: 5,
				state: {
					saved: 5,
					reason: "inactive",
					replaced: false,
					pending: 0,
				},
			});

			const scRes = await fetch(new URL("/shadowed", baseUrl));
			expect(scRes.status).toBe(200);
			expect(await scRes.json()).toEqual({
				before: undefined,
				after: "inactive",
			});

			const trRes = await fetch(new URL("/throwing-read", baseUrl));
			expect(trRes.status).toBe(200);
			expect(await trRes.json()).toEqual({
				first: { constructions: 1, getterCalls: 1, hits: 1 },
				second: { constructions: 1, getterCalls: 1, hits: 2 },
				afterEvict: { constructions: 2, getterCalls: 2, hits: 1 },
			});

			const plainRes = await fetch(new URL("/plain", baseUrl));
			expect(plainRes.status).toBe(200);
			expect(await plainRes.json()).toEqual({
				before: 1,
				after: 1,
			});
		});
	});

	test("works without the experimental flag without exposing an undefined method", async ({
		expect,
	}) => {
		const root = createWorker({
			entry: `
import { DurableObject } from "cloudflare:workers";

export class Checkpoint extends DurableObject {}
export class ShadowedCall extends DurableObject {}
export class ThrowingRead extends DurableObject {}
export class Plain extends DurableObject {
	ping() {
		return "pong";
	}
}

export default {
	async fetch(_request, env) {
		const stub = env.PLAIN.getByName("no-exp");
		let undefinedThrew = false;
		try {
			await stub["undefined"]();
		} catch {
			undefinedThrew = true;
		}
		return Response.json({
			ping: await stub.ping(),
			undefinedThrew,
		});
	},
};
`,
		});

		await withDevServer(root, async (baseUrl) => {
			const res = await fetch(baseUrl);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({
				ping: "pong",
				undefinedThrew: true,
			});
		});
	});
});
