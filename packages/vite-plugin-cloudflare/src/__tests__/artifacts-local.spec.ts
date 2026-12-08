import * as fs from "node:fs";
import * as path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import {
	pushGitFixture,
	runFixtureGit,
} from "@cloudflare/workers-utils/test-helpers";
import { createLogger, createServer } from "vite";
import { afterEach, test, vi } from "vitest";

// Excluded from type checking, so a crashed run cannot leave a stray
// `cloudflare.config.ts` in the plugin sources. A temp directory does not
// work on Windows: Vite cannot load the entry from 8.3 paths like RUNNER~1.
const FIXTURES_ROOT = path.resolve(__dirname, "fixtures", "artifacts-local");

const CONFIG = `import { bindings, defineConfig } from "@cloudflare/config";

export default defineConfig({
	worker: {
		name: "vite-artifacts-local",
		entrypoint: "./index.js",
		compatibilityDate: "2026-09-03",
		env: {
			REPOS: bindings.artifacts({
				namespace: "examples",
				dev: { remote: false },
			}),
		},
	},
});
`;

const WORKER = `export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/create") return Response.json(await env.REPOS.create("demo"));
    if (pathname === "/list") return Response.json(await env.REPOS.list());
    const repo = await env.REPOS.get("demo");
    if (pathname === "/file") {
      const file = await repo.readFile({ ref: "main", path: "hello.txt" });
      return new Response(file ?? "missing", { status: file ? 200 : 404 });
    }
    return Response.json(await repo.info());
  }
};`;

function createFixture(
	remote: boolean | undefined,
	config = CONFIG,
	worker = WORKER
): string {
	fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
	const root = fs.realpathSync(
		fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-"))
	);
	fs.writeFileSync(
		path.join(root, "package.json"),
		JSON.stringify({ type: "module" })
	);
	fs.writeFileSync(
		path.join(root, "cloudflare.config.ts"),
		config.replace(
			"dev: { remote: false },",
			remote === undefined ? "" : `dev: { remote: ${remote} },`
		)
	);
	fs.writeFileSync(path.join(root, "index.js"), worker);
	return root;
}

afterEach(() => vi.unstubAllEnvs());

test("Vite native Artifacts event triggers start a Workflow", async ({
	expect,
	onTestFinished,
}) => {
	const root = createFixture(
		false,
		`
import { defineConfig, exports } from "@cloudflare/config";
export default defineConfig({ worker: {
	name: "vite-artifacts-local", entrypoint: "./index.js",
	compatibilityDate: "2026-09-03",
	env: {
		REPOS: { type: "artifacts", namespace: "examples", dev: { remote: false } },
		EVENTS: { type: "kv" },
	},
	exports: { OnEvent: exports.workflow({ name: "on-event", events: [{
		type: "cf.artifacts.repo.created", filter: { namespace: "examples" },
	}] }) },
} });
`,
		`
import { WorkflowEntrypoint } from "cloudflare:workers";
export class OnEvent extends WorkflowEntrypoint {
	async run(event, step) {
		await step.do("record", async () => {
			await this.env.EVENTS.put("event", JSON.stringify(event.payload));
			return "recorded";
		});
	}
}
export default {
	async fetch(request, env) {
		if (request.method === "POST") return Response.json(await env.REPOS.create("demo"));
		return new Response(await env.EVENTS.get("event"));
	}
};
`
	);
	onTestFinished(() => removeDirSync(root));
	const server = await createServer({
		root,
		configFile: false,
		logLevel: "silent",
		server: { port: 0 },
		plugins: [
			cloudflare({
				inspectorPort: false,
				persistState: false,
				remoteBindings: false,
			}),
		],
	});
	try {
		await server.listen();
		const url = server.resolvedUrls?.local[0];
		if (!url) {
			throw new Error("Vite server did not provide a local URL");
		}
		expect((await fetch(url, { method: "POST" })).ok).toBe(true);
		await vi.waitFor(
			async () => {
				const message = await (await fetch(url)).json();
				expect(message).toMatchObject({
					type: "cf.artifacts.repo.created",
					source: { namespace: "examples", repoName: "demo" },
				});
			},
			{ timeout: 10_000 }
		);
	} finally {
		await server.close();
	}
});

test("Vite native Artifacts Git events start a Workflow", async ({
	expect,
	onTestFinished,
}) => {
	const root = createFixture(
		false,
		`
import { defineConfig, exports } from "@cloudflare/config";
export default defineConfig({ worker: {
	name: "vite-artifacts-git-events", entrypoint: "./index.js",
	compatibilityDate: "2026-09-03",
	env: {
		REPOS: { type: "artifacts", namespace: "examples", dev: { remote: false } },
		EVENTS: { type: "kv" },
	},
	exports: { RecordRepoEvent: exports.workflow({ name: "record-git-events", events: [
		{ type: "cf.artifacts.repo.pushed", filter: { namespace: "examples", repoName: "demo" } },
		{ type: "cf.artifacts.repo.cloned" },
		{ type: "cf.artifacts.repo.fetched" },
	] }) },
} });
`,
		`
import { WorkflowEntrypoint } from "cloudflare:workers";
export class RecordRepoEvent extends WorkflowEntrypoint {
	async run(event, step) {
		await step.do("record", async () => {
			const { type, source } = event.payload;
			await this.env.EVENTS.put(
				type + ":" + source.repoName + ":" + event.instanceId,
				JSON.stringify(event.payload)
			);
			return "recorded";
		});
	}
}
export default {
	async fetch(request, env) {
		const name = new URL(request.url).pathname.slice(1);
		if (request.method === "POST") return Response.json(await env.REPOS.create(name));
		const { keys } = await env.EVENTS.list();
		return Response.json(
			keys.map(({ name }) => name.slice(0, name.lastIndexOf(":"))).sort()
		);
	}
};
`
	);
	onTestFinished(() => removeDirSync(root));
	const server = await createServer({
		root,
		configFile: false,
		logLevel: "silent",
		server: { port: 0 },
		plugins: [
			cloudflare({
				inspectorPort: false,
				persistState: false,
				remoteBindings: false,
			}),
		],
	});
	try {
		await server.listen();
		const url = server.resolvedUrls?.local[0];
		if (!url) {
			throw new Error("Vite server did not provide a local URL");
		}
		const created: Record<string, { remote: string; token: string }> = {};
		for (const name of ["ignored", "demo"]) {
			created[name] = (await (
				await fetch(new URL(name, url), { method: "POST" })
			).json()) as { remote: string; token: string };
			await pushGitFixture({
				directory: path.join(root, `git-${name}`),
				remote: created[name].remote,
				token: created[name].token,
				files: { "hello.txt": "hello artifacts\n" },
			});
		}
		const demo = created.demo;
		if (!demo) {
			throw new Error("Repository demo was not created");
		}
		const git = (cwd: string, ...args: string[]) =>
			runFixtureGit({ cwd: path.join(root, cwd), token: demo.token, args });
		await git(".", "clone", demo.remote, "git-clone");
		// A fetch only negotiates when there is something new to fetch.
		await git("git-demo", "commit", "--allow-empty", "-m", "second");
		await git("git-demo", "push", demo.remote, "main");
		await git("git-clone", "fetch", "origin");

		await vi.waitFor(
			async () => {
				expect(await (await fetch(url)).json()).toEqual([
					"cf.artifacts.repo.cloned:demo",
					"cf.artifacts.repo.fetched:demo",
					"cf.artifacts.repo.pushed:demo",
					"cf.artifacts.repo.pushed:demo",
				]);
			},
			{ timeout: 15_000 }
		);
	} finally {
		await server.close();
	}
});

test.for([
	{ label: "explicit local", remote: false, remoteBindings: true },
	// Omitted `remote` is local without starting a remote proxy session, so it
	// works with no Cloudflare credentials.
	{ label: "omitted remote", remote: undefined, remoteBindings: true },
	{
		label: "omitted remote with sessions disabled",
		remote: undefined,
		remoteBindings: false,
	},
	{
		label: "explicit remote with sessions disabled",
		remote: true,
		remoteBindings: false,
	},
])(
	"Vite dev serves local Artifacts: $label",
	async ({ remote, remoteBindings }, { expect, onTestFinished }) => {
		vi.stubEnv("CLOUDFLARE_API_TOKEN", undefined);
		vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", undefined);
		const root = createFixture(remote);
		onTestFinished(() => removeDirSync(root));
		const warnings: string[] = [];
		const customLogger = createLogger("silent");
		customLogger.warn = (message) => void warnings.push(message);
		const server = await createServer({
			root,
			configFile: false,
			customLogger,
			server: { port: 0 },
			plugins: [
				cloudflare({
					inspectorPort: false,
					persistState: false,
					remoteBindings,
				}),
			],
		});
		let gitUrl: string | undefined;
		try {
			await server.listen();
			const url = server.resolvedUrls?.local[0];
			if (!url) {
				throw new Error("Vite server did not provide a local URL");
			}
			const created = (await (await fetch(new URL("create", url))).json()) as {
				remote: string;
				token: string;
			};
			gitUrl = created.remote;
			expect(new URL(gitUrl).hostname).toBe("127.0.0.1");
			await pushGitFixture({
				directory: path.join(root, "git-fixture"),
				remote: created.remote,
				token: created.token,
				files: { "hello.txt": "hello artifacts\n" },
			});
			expect(await (await fetch(new URL("file", url))).text()).toBe(
				"hello artifacts\n"
			);
			const listed = (await (await fetch(new URL("list", url))).json()) as {
				repos: unknown[];
			};
			expect(listed.repos).toHaveLength(1);
			const info = (await (await fetch(new URL("info", url))).json()) as {
				name: string;
			};
			expect(info.name).toBe("demo");
			// The default changed only where remote bindings are enabled.
			const defaultWarning =
				"Artifacts binding REPOS uses the local simulator by default. Set `dev: { remote: true }` to use deployed repos, or `dev: { remote: false }` to silence this warning.";
			if (remote === undefined && remoteBindings) {
				expect(warnings).toContain(defaultWarning);
			} else {
				expect(warnings).not.toContain(defaultWarning);
			}
		} finally {
			await server.close();
		}
		await expect(
			fetch(gitUrl + "/info/refs?service=git-upload-pack")
		).rejects.toThrow();
	}
);
