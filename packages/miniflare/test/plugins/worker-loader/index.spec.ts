import { Miniflare } from "miniflare";
import { afterEach, test, vi } from "vitest";
import { singleModuleManifest, useDispose } from "../../test-shared";
import type { WorkerOptions } from "miniflare";

// Retains 128 MiB on `/allocate`: over the 64 MiB limit used below, but far
// below the limits V8 uses by default.
const LOADED_SCRIPT = `
	const retained = [];
	let requests = 0;
	export default {
		fetch(request) {
			requests++;
			if (new URL(request.url).pathname === "/allocate") {
				for (let i = 0; i < 128; i++) {
					retained.push(new Uint8Array(1024 * 1024).fill(1));
				}
			}
			return new Response(String(requests));
		}
	}
`;

// Counts requests to `/loader` itself, and passes the rest to the loaded Worker.
const LOADER_SCRIPT = `
	let requests = 0;
	export default {
		async fetch(request, env) {
			if (new URL(request.url).pathname === "/loader") {
				return new Response(String(++requests));
			}
			const worker = env.LOADER.get("counter", () => ({
				compatibilityDate: "2025-05-01",
				mainModule: "index.js",
				modules: { "index.js": ${JSON.stringify(LOADED_SCRIPT)} },
			}));
			try {
				return await worker.getEntrypoint().fetch(request);
			} catch (e) {
				return new Response(String(e), { status: 500 });
			}
		}
	}
`;

function createMiniflare(dev?: WorkerOptions["dev"]) {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(LOADER_SCRIPT),
					env: { LOADER: { type: "worker-loader" } },
				},
				dev,
			},
		],
	});
	useDispose(mf);
	return mf;
}

async function fetchText(mf: Miniflare, pathname: string) {
	const response = await mf.dispatchFetch(`http://localhost${pathname}`);
	return response.text();
}

afterEach(() => {
	vi.unstubAllEnvs();
});

test("unloads a loaded Worker that exceeds `unsafeLoaderMemoryMb`", async ({
	expect,
}) => {
	const mf = createMiniflare({ unsafeLoaderMemoryMb: 64 });
	expect(await fetchText(mf, "/loader")).toBe("1");
	expect(await fetchText(mf, "/")).toBe("1");

	await fetchText(mf, "/allocate");

	// The loaded Worker starts afresh, but the Worker that loaded it does not
	await vi.waitFor(async () => expect(await fetchText(mf, "/")).toBe("1"));
	expect(await fetchText(mf, "/loader")).toBe("2");
});

test("does not apply `unsafeMemoryMb` to loaded Workers", async ({
	expect,
}) => {
	vi.stubEnv("WORKERD_ISOLATE_MEMORY_MB", undefined);
	const mf = createMiniflare({ unsafeMemoryMb: 64 });
	expect(await fetchText(mf, "/")).toBe("1");

	await fetchText(mf, "/allocate");

	expect(await fetchText(mf, "/")).toBe("3");
});
