import assert from "node:assert";
import * as fs from "node:fs/promises";
import { cloudflare } from "@cloudflare/vite-plugin";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { createServer } from "vite";
import { test } from "vitest";
import type { InlineConfig } from "vite";

runInTempDir();

const svg = `<svg xmlns="http://www.w3.org/2000/svg"><title>Vite</title></svg>`;

async function writePublicFile(fileName = "vite.svg") {
	await fs.mkdir("public", { recursive: true });
	await fs.writeFile(`public/${fileName}`, svg);
}

async function writeConfig(config: string) {
	await fs.writeFile("cloudflare.config.ts", config);
}

async function startServer(config: InlineConfig = {}) {
	const server = await createServer({
		configFile: false,
		logLevel: "silent",
		...config,
		plugins: [
			cloudflare({
				inspectorPort: false,
				persistState: false,
				types: { generate: false },
			}),
		],
	});
	await server.listen(0);
	const url = server.resolvedUrls?.local[0];
	assert(url);

	return { server, url };
}

test("rejects a non-GET request for a public file under a non-root base", async ({
	expect,
}) => {
	await writePublicFile();
	await writeConfig(
		`export default { worker: {
	name: "public-file-base",
	compatibilityDate: "2024-12-30",
	assets: { basePath: "/app" },
} };`
	);

	const { server, url } = await startServer({ base: "/app/" });
	try {
		const get = await fetch(new URL("/app/vite.svg", url));
		expect(get.status).toBe(200);
		expect(await get.text()).toBe(svg);

		const post = await fetch(new URL("/app/vite.svg", url), {
			method: "POST",
		});
		expect(post.status).toBe(405);
	} finally {
		await server.close();
	}
});

test("answers a non-GET request for a public file under a base the Workers do not serve as a deployment does", async ({
	expect,
}) => {
	await writePublicFile();
	await writeConfig(
		`export default { worker: {
	name: "public-file-base-without-base-path",
	compatibilityDate: "2024-12-30",
	assets: {},
} };`
	);

	const { server, url } = await startServer({ base: "/app/" });
	try {
		const get = await fetch(new URL("/app/vite.svg", url));
		expect(get.status).toBe(200);

		// Without the matching `assets.basePath`, the Workers serve nothing at this
		// base, so the request is answered as a deployment answers it, not with the
		// file's body.
		const post = await fetch(new URL("/app/vite.svg", url), {
			method: "POST",
		});
		expect(post.status).toBe(404);
	} finally {
		await server.close();
	}
});

test("rejects a non-GET request for a public file whose name needs percent-encoding", async ({
	expect,
}) => {
	await writePublicFile("vite file.svg");
	await writeConfig(
		`export default { worker: {
	name: "public-file-encoded-name",
	compatibilityDate: "2024-12-30",
	assets: {},
} };`
	);

	const { server, url } = await startServer();
	try {
		const get = await fetch(new URL("/vite%20file.svg", url));
		expect(get.status).toBe(200);
		expect(await get.text()).toBe(svg);

		const post = await fetch(new URL("/vite%20file.svg", url), {
			method: "POST",
		});
		expect(post.status).toBe(405);
	} finally {
		await server.close();
	}
});

test.for([
	{ fileName: "100%.svg", pathname: "/100%25.svg" },
	{ fileName: "hash#name.svg", pathname: "/hash%23name.svg" },
	{ fileName: "query?name.svg", pathname: "/query%3Fname.svg" },
])(
	"rejects a non-GET request for a public file named $fileName",
	async ({ fileName, pathname }, { expect }) => {
		await writePublicFile(fileName);
		await writeConfig(
			`export default { worker: {
	name: "public-file-encoded-name",
	compatibilityDate: "2024-12-30",
	assets: {},
} };`
		);

		const { server, url } = await startServer();
		try {
			const post = await fetch(new URL(pathname, url), { method: "POST" });
			expect(post.status).toBe(405);
		} finally {
			await server.close();
		}
	}
);

test("rejects a non-GET request for a public file a Worker forwards to the ASSETS binding", async ({
	expect,
}) => {
	await writePublicFile();
	await writeConfig(
		`export default { worker: {
	name: "public-file-assets-binding",
	entrypoint: "./worker.ts",
	compatibilityDate: "2024-12-30",
	assets: {},
	env: { ASSETS: { type: "assets" } },
} };`
	);
	await fs.writeFile(
		"worker.ts",
		`export default { fetch(request, env) {
	return env.ASSETS.fetch(request);
} };`
	);

	const { server, url } = await startServer();
	try {
		const post = await fetch(new URL("/vite.svg", url), { method: "POST" });
		expect(post.status).toBe(405);
		expect(await post.text()).toBe("");
	} finally {
		await server.close();
	}
});

test("lets a Worker that runs first answer a non-GET request for a public file", async ({
	expect,
}) => {
	await writePublicFile();
	await writeConfig(
		`export default { worker: {
	name: "public-file-run-worker-first",
	entrypoint: "./worker.ts",
	compatibilityDate: "2024-12-30",
	assets: { runWorkerFirst: true },
} };`
	);
	await fs.writeFile(
		"worker.ts",
		`export default { fetch(request) {
	return new Response("Worker " + request.method);
} };`
	);

	const { server, url } = await startServer();
	try {
		const post = await fetch(new URL("/vite.svg", url), { method: "POST" });
		expect(post.status).toBe(200);
		expect(await post.text()).toBe("Worker POST");
	} finally {
		await server.close();
	}
});
