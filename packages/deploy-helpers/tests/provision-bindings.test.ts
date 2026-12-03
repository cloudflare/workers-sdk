import { APIError } from "@cloudflare/workers-utils";
import { normalizeAndValidateConfig } from "@cloudflare/workers-utils/config";
import { beforeEach, describe, it, vi } from "vitest";
import { provisionBindings } from "../src/deploy/helpers/provision-bindings";
import { initDeployHelpersContext } from "../src/shared/context";
import type { FetchResultFetcher } from "@cloudflare/workers-utils";

describe("automatic R2 provisioning", () => {
	const fetchResult = vi.fn<FetchResultFetcher>();
	const { config } = normalizeAndValidateConfig(
		{ name: "test-worker", compatibility_date: "2026-01-01" },
		"wrangler.json",
		undefined,
		{}
	);

	beforeEach(() => {
		initDeployHelpersContext({
			fetchResult: fetchResult as FetchResultFetcher,
			fetchListResult: vi.fn(),
			fetchPagedListResult: vi.fn(),
			fetchKVGetValue: vi.fn(),
			confirm: vi.fn(),
			prompt: vi.fn(),
			select: vi.fn(),
			logger: {
				debug: vi.fn(),
				error: vi.fn(),
				info: vi.fn(),
				log: vi.fn(),
				warn: vi.fn(),
			},
		});
		fetchResult
			.mockResolvedValueOnce({ bindings: [] })
			.mockResolvedValueOnce({ buckets: [{ name: "test-worker-files" }] });
	});

	function provisionR2(
		skipConfigWriteback: boolean,
		bucket?: { bucket_name?: string; jurisdiction?: string }
	) {
		return provisionBindings(
			{ FILES: { type: "r2_bucket", ...bucket } },
			"account-id",
			"test-worker",
			true,
			config,
			{
				skipConfigWriteback,
				d1ListCommand: "d1 list",
				d1DeleteCommand: "d1 delete",
			}
		);
	}

	function mockBucketError(status: number, code: number, message: string) {
		const error = new APIError({
			text: "R2 bucket creation failed",
			status,
			notes: [{ text: message }],
			telemetryMessage: false,
		});
		error.code = code;
		fetchResult.mockRejectedValueOnce(error);
		return error;
	}

	it("explains how to recover from a build output bucket name conflict", async ({
		expect,
	}) => {
		mockBucketError(409, 10004, "Bucket already exists.");

		await expect(provisionR2(true)).rejects.toThrowErrorMatchingInlineSnapshot(`
			[Error: Couldn't provision R2 binding "FILES" for Worker "test-worker".
			The bucket "test-worker-files" already exists. A previous deploy may have created it before the Worker upload failed.

			Inspect it with: cf r2 buckets get test-worker-files

			If this is the bucket you want, set 'name' to "test-worker-files" on the "FILES" binding in your project config. Otherwise, set an unused bucket name. Then rebuild and retry your command.]
		`);
		expect(fetchResult).toHaveBeenLastCalledWith(
			config,
			"/accounts/account-id/r2/buckets",
			expect.objectContaining({
				method: "POST",
				body: '{"name":"test-worker-files"}',
			})
		);

		fetchResult.mockClear();
		fetchResult
			.mockResolvedValueOnce({ bindings: [] })
			.mockResolvedValueOnce({ name: "test-worker-files" });
		await provisionR2(true, { bucket_name: "test-worker-files" });
		expect(fetchResult).toHaveBeenCalledTimes(2);
		expect(fetchResult).toHaveBeenLastCalledWith(
			config,
			"/accounts/account-id/r2/buckets/test-worker-files",
			{ method: "GET", headers: {} }
		);
	});

	it("includes Wrangler's setting and the bucket jurisdiction in the guidance", async ({
		expect,
	}) => {
		const cause = mockBucketError(500, 10001, "Bucket already exists.");

		await expect(
			provisionR2(false, { jurisdiction: "eu" })
		).rejects.toMatchObject({
			cause,
			message: expect.stringContaining(
				"Inspect it with: wrangler r2 bucket info test-worker-files --jurisdiction eu\n\nIf this is the bucket you want, set 'bucket_name' to \"test-worker-files\""
			),
		});
	});

	it("preserves an unrelated R2 internal error", async ({ expect }) => {
		const error = mockBucketError(500, 10001, "Internal server error");

		await expect(provisionR2(true)).rejects.toBe(error);
	});
});
