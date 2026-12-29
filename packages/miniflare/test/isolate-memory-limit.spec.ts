import { Miniflare } from "miniflare";
import { afterEach, test, vi } from "vitest";
import { singleModuleManifest, useDispose } from "./test-shared";
import type { WorkerOptions } from "miniflare";

const MEMORY_LIMIT_MESSAGE =
	"Terminating Worker isolate due to memory pressure";

// Retains 128 MiB on `/allocate`: over the 64 MiB limit used below, but far
// below the limits V8 uses by default.
const SCRIPT = `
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

function createMiniflare(dev?: WorkerOptions["dev"]) {
	const logs: string[] = [];
	const mf = new Miniflare({
		handleStructuredLogs: ({ message }) => logs.push(message),
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(SCRIPT),
				},
				dev,
			},
		],
	});
	useDispose(mf);
	return { mf, logs };
}

/** Sends a request that may fail because its isolate is terminated. */
async function allocate(mf: Miniflare) {
	const response = await mf.dispatchFetch("http://localhost/allocate");
	await response.text();
}

async function countRequests(mf: Miniflare) {
	const response = await mf.dispatchFetch("http://localhost");
	return response.text();
}

afterEach(() => {
	vi.unstubAllEnvs();
});

test("restarts an isolate that exceeds `unsafeMemoryMb`", async ({
	expect,
}) => {
	const { mf, logs } = createMiniflare({ unsafeMemoryMb: 64 });
	expect(await countRequests(mf)).toBe("1");

	await allocate(mf);

	// The runtime keeps serving requests, from an isolate with fresh state
	await vi.waitFor(async () => expect(await countRequests(mf)).toBe("1"));
	expect(logs.join("\n")).toContain(MEMORY_LIMIT_MESSAGE);
});

test("does not limit isolate memory by default", async ({ expect }) => {
	vi.stubEnv("WORKERD_ISOLATE_MEMORY_MB", undefined);
	const { mf, logs } = createMiniflare();
	expect(await countRequests(mf)).toBe("1");

	await allocate(mf);

	expect(await countRequests(mf)).toBe("3");
	expect(logs.join("\n")).not.toContain(MEMORY_LIMIT_MESSAGE);
});

test("prefers `unsafeMemoryMb` over `WORKERD_ISOLATE_MEMORY_MB`", async ({
	expect,
}) => {
	vi.stubEnv("WORKERD_ISOLATE_MEMORY_MB", "64");

	const fromEnv = createMiniflare();
	await allocate(fromEnv.mf);
	await vi.waitFor(async () =>
		expect(await countRequests(fromEnv.mf)).toBe("1")
	);

	const overridden = createMiniflare({ unsafeMemoryMb: 0 });
	await allocate(overridden.mf);
	expect(await countRequests(overridden.mf)).toBe("2");
});
