import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, test } from "vitest";
import { CorePaths } from "../../../src/workers/core/constants";
import { disposeWithRetry, singleModuleManifest } from "../../test-shared";

const BASE_URL = `http://localhost${CorePaths.EXPLORER}/api`;

interface BulkDeleteResponse {
	success: boolean;
	result: unknown;
	errors: { code: number; message: string }[];
}

// https://github.com/cloudflare/workers-sdk/issues/17037
// The Cloudflare API's Delete Objects endpoint deletes the keys that exist, but
// answers HTTP 200 with `success: false`, `result: null` and one error (code
// 10007) per key that does not exist.
describe("R2 bulk delete reports missing keys", () => {
	let mf: Miniflare;

	beforeAll(async () => {
		mf = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(
							`export default { fetch() { return new Response("user worker"); } }`
						),
						env: {
							TEST_BUCKET: { type: "r2", name: "test-bucket" },
						},
					},
				},
			],
		});
	});

	afterAll(async () => {
		await disposeWithRetry(mf);
	});

	async function bulkDelete(keys: string[]) {
		const response = await mf.dispatchFetch(
			`${BASE_URL}/r2/buckets/test-bucket/objects`,
			{
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(keys),
			}
		);
		expectStatus(response.status);
		return (await response.json()) as BulkDeleteResponse;
	}

	function expectStatus(status: number) {
		if (status !== 200) {
			throw new Error(`Expected status 200, got ${status}`);
		}
	}

	test("fails one key while still deleting the existing key", async ({
		expect,
	}) => {
		const r2 = await mf.getR2Bucket("TEST_BUCKET");
		await r2.put("mixed-first.txt", "sample");

		const data = await bulkDelete(["mixed-first.txt", "mixed-absent.txt"]);

		expect(await r2.head("mixed-first.txt")).toBeNull();
		expect(data.success).toBe(false);
		expect(data.result).toBeNull();
		expect(data.errors).toHaveLength(1);
		expect(data.errors[0]).toMatchObject({ code: 10007 });
	});

	test("fails one key per missing key when every key is missing", async ({
		expect,
	}) => {
		const data = await bulkDelete(["all-absent-1.txt", "all-absent-2.txt"]);

		expect(data.success).toBe(false);
		expect(data.result).toBeNull();
		expect(data.errors).toHaveLength(2);
		for (const error of data.errors) {
			expect(error).toMatchObject({ code: 10007 });
		}
	});

	test("succeeds when every key exists", async ({ expect }) => {
		const r2 = await mf.getR2Bucket("TEST_BUCKET");
		await r2.put("exists-1.txt", "one");
		await r2.put("exists-2.txt", "two");

		const data = await bulkDelete(["exists-1.txt", "exists-2.txt"]);

		expect(data.success).toBe(true);
		expect(data.errors).toEqual([]);
		expect(data.result).toEqual([
			{ key: "exists-1.txt" },
			{ key: "exists-2.txt" },
		]);
		expect(await r2.head("exists-1.txt")).toBeNull();
		expect(await r2.head("exists-2.txt")).toBeNull();
	});
});
