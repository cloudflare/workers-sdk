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

/**
 * Creates a project whose entry Worker calls an RPC method on an auxiliary
 * Worker's entrypoint, whose instances are Proxies.
 */
function createProject(): string {
	fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
	const root = fs.realpathSync(
		fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-"))
	);
	fs.mkdirSync(path.join(root, "src"));
	fs.writeFileSync(
		path.join(root, "cloudflare.config.ts"),
		[
			"import { bindings, defineConfig } from '@cloudflare/config';",
			"export default defineConfig({",
			"  worker: {",
			"    name: 'worker-a',",
			"    entrypoint: './src/index.ts',",
			"    compatibilityDate: '2024-12-30',",
			"    env: {",
			"      PROXIED_ENTRYPOINT: bindings.worker({ worker: 'worker-b', exportName: 'ProxiedEntrypoint' }),",
			"    },",
			"  },",
			"});",
		].join("\n")
	);
	fs.writeFileSync(
		path.join(root, "src/index.ts"),
		[
			"export default {",
			"  async fetch(request, env) {",
			"    return new Response(await env.PROXIED_ENTRYPOINT.hello());",
			"  },",
			"};",
		].join("\n")
	);
	fs.writeFileSync(
		path.join(root, "src/callee.ts"),
		[
			'import { WorkerEntrypoint } from "cloudflare:workers";',
			"",
			"export class ProxiedEntrypoint extends WorkerEntrypoint {",
			"	#secret() {",
			'		return "ok";',
			"	}",
			"",
			"	hello() {",
			"		return this.#secret();",
			"	}",
			"",
			"	// Returns a Proxy around the instance, as instrumentation libraries",
			"	// such as Sentry's withSentry() do.",
			"	constructor(ctx, env) {",
			"		super(ctx, env);",
			"",
			"		return new Proxy(this, {",
			"			get(target, key) {",
			"				const value = Reflect.get(target, key);",
			'				return typeof value === "function" ? value.bind(target) : value;',
			"			},",
			"		});",
			"	}",
			"}",
		].join("\n")
	);
	return root;
}

describe("RPC to an entrypoint whose instances are Proxies", () => {
	const roots: string[] = [];

	afterEach(() => {
		for (const root of roots.splice(0)) {
			removeDirSync(root);
		}
	});

	test("calls a method that uses a #private member", async ({ expect }) => {
		const root = createProject();
		roots.push(root);

		const server = await createServer({
			root,
			configFile: false,
			logLevel: "silent",
			plugins: [
				cloudflare({
					inspectorPort: false,
					persistState: false,
					auxiliaryWorkers: [
						{
							config: {
								name: "worker-b",
								entrypoint: "./src/callee.ts",
								compatibilityDate: "2024-12-30",
							},
						},
					],
				}),
			],
		});

		try {
			await server.listen(0);
			const url = server.resolvedUrls?.local[0];
			assert(url, "Expected the server URL to be defined");

			const response = await fetch(new URL("/rpc", url));
			expect(await response.text()).toBe("ok");
		} finally {
			await server.close();
		}
	});
});
