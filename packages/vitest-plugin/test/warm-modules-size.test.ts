import fs from "node:fs/promises";
import path from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { describe, it } from "vitest";
import { inlineCachedModules } from "../src/pool/cloudflare-pool-worker";
import { structuredSerializableStringify } from "../src/pool/index";

// workerd closes a WebSocket that receives a message over 32 MiB.
const WORKERD_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

describe("inlineCachedModules", () => {
	runInTempDir();

	/** Writes `count` cache files of `size` copies of `char` and an index, as a warm-modules map. */
	async function writeCachedModules(count: number, size: number, char: string) {
		const warm: Record<string, unknown> = {};
		for (let i = 0; i < count; i++) {
			const tmp = path.resolve(`cache-${i}`);
			// Distinct contents, since the serialiser stores equal strings once.
			await fs.writeFile(tmp, `${char.repeat(size)}${i}`);
			warm[`/module-${i}.ts`] = {
				cached: true,
				tmp,
				file: `/module-${i}.ts`,
				id: `/module-${i}.ts`,
				url: `/module-${i}.ts`,
				invalidate: false,
			};
		}
		return warm;
	}

	it("inlines every cached module when they are small", async ({ expect }) => {
		const warm = await writeCachedModules(4, 1024, "x");

		const inlined = inlineCachedModules(warm) as Record<
			string,
			{ code: string }
		>;

		expect(Object.keys(inlined)).toHaveLength(4);
		expect(inlined["/module-0.ts"].code).toBe(`${"x".repeat(1024)}0`);
	});

	it("keeps the serialised reply under workerd's message limit", async ({
		expect,
	}) => {
		// 5 MiB of `x` is well under any budget in bytes on disk and on the wire.
		const plain = inlineCachedModules(
			await writeCachedModules(5, 1024 * 1024, "x")
		);
		expect(Object.keys(plain as object)).toHaveLength(5);

		// 6 MiB of `<` is under the budget on disk too, but the serialiser escapes
		// each `<` as `\u003C`, so it takes ~36 MiB on the wire.
		const escaped = inlineCachedModules(
			await writeCachedModules(5, 1.2 * 1024 * 1024, "<")
		) as Record<string, unknown>;

		expect(
			Buffer.byteLength(structuredSerializableStringify(escaped))
		).toBeLessThan(WORKERD_MAX_MESSAGE_BYTES);
		// Modules over the budget are left out, for Vitest to fetch one by one.
		expect(Object.keys(escaped).length).toBeGreaterThan(0);
		expect(Object.keys(escaped).length).toBeLessThan(5);
	});
});
