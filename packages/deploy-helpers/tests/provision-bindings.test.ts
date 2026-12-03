import { APIError } from "@cloudflare/workers-utils";
import { normalizeAndValidateConfig } from "@cloudflare/workers-utils/config";
import { beforeEach, describe, it, vi } from "vitest";
import { provisionBindings } from "../src/deploy/helpers/provision-bindings";
import { initDeployHelpersContext } from "../src/shared/context";
import type { Binding, FetchResultFetcher } from "@cloudflare/workers-utils";

describe("provisioning name conflicts", () => {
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
			fetchListResult: vi.fn().mockResolvedValue([]),
			fetchPagedListResult: vi.fn().mockResolvedValue([]),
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
		fetchResult.mockResolvedValueOnce({ bindings: [] });
	});

	function provision(
		binding: Binding,
		command: string,
		skipConfigWriteback: boolean,
		bindingName = "FILES"
	) {
		return provisionBindings(
			{ [bindingName]: binding },
			"account-id",
			"test-worker",
			true,
			config,
			{
				command,
				skipConfigWriteback,
				d1ListCommand: "d1 list",
				d1DeleteCommand: "d1 delete",
			}
		);
	}

	function mockCreateError(status: number, code: number, message: string) {
		const error = new APIError({
			text: "Resource creation failed",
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
		fetchResult.mockResolvedValueOnce({
			buckets: [{ name: "test-worker-files" }],
		});
		mockCreateError(409, 10004, "Bucket already exists.");

		await expect(provision({ type: "r2_bucket" }, "cf deploy", true)).rejects
			.toThrowErrorMatchingInlineSnapshot(`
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
		await provision(
			{ type: "r2_bucket", bucket_name: "test-worker-files" },
			"cf deploy",
			true
		);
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
		fetchResult.mockResolvedValueOnce({ buckets: [] });
		const cause = mockCreateError(500, 10001, "Bucket already exists.");

		await expect(
			provision(
				{ type: "r2_bucket", jurisdiction: "eu" },
				"wrangler versions upload",
				true
			)
		).rejects.toMatchObject({
			cause,
			message: expect.stringContaining(
				"Inspect it with: wrangler r2 bucket info test-worker-files --jurisdiction eu\n\nIf this is the bucket you want, set 'bucket_name' to \"test-worker-files\""
			),
		});
	});

	it("preserves an unrelated R2 internal error", async ({ expect }) => {
		fetchResult.mockResolvedValueOnce({ buckets: [] });
		const error = mockCreateError(500, 10001, "Internal server error");

		await expect(
			provision({ type: "r2_bucket" }, "cf deploy", true)
		).rejects.toBe(error);
	});

	const cases = [
		{
			binding: { type: "d1" },
			status: 400,
			code: 7502,
			message: "Database name is unavailable",
			cf: [
				"cf d1 list --name test-worker-resource",
				"set 'name' to \"test-worker-resource\"",
			],
			wrangler: [
				"wrangler d1 list",
				"set 'database_name' to \"test-worker-resource\"",
			],
		},
		{
			binding: { type: "kv_namespace" },
			status: 400,
			code: 10014,
			message: "A namespace with this account ID and title already exists",
			cf: [
				"cf kv namespaces list",
				"set 'id'",
				"cf kv namespaces create --title <new-title>",
			],
			wrangler: [
				"wrangler kv namespace list",
				"set 'id'",
				"wrangler kv namespace create <new-title>",
			],
		},
		{
			binding: { type: "queue" },
			status: 409,
			code: 0,
			message: "A queue with that name already exists",
			cf: ["cf queues list", "set 'name' to \"test-worker-resource\""],
			wrangler: [
				"wrangler queues info test-worker-resource",
				"set 'queue' to \"test-worker-resource\"",
			],
		},
		{
			binding: { type: "dispatch_namespace" },
			status: 409,
			code: 0,
			message: "Dispatch namespace already exists",
			cf: [
				"cf workers-for-platforms dispatch-namespaces get test-worker-resource",
				"set 'namespace' to \"test-worker-resource\"",
			],
			wrangler: [
				"wrangler dispatch-namespace get test-worker-resource",
				"set 'namespace' to \"test-worker-resource\"",
			],
		},
		{
			binding: { type: "flagship" },
			status: 409,
			code: 0,
			message: "App with this name already exists",
			cf: [
				"cf flagship apps list",
				"set 'id'",
				"cf flagship apps create --name <new-name>",
			],
			wrangler: [
				"wrangler flagship apps list",
				"set 'app_id'",
				"wrangler flagship apps create <new-name>",
			],
		},
		{
			binding: { type: "ai_search_namespace", namespace: "configured-search" },
			status: 409,
			code: 7064,
			message: "namespace_already_exists",
			cf: [
				"cf ai-search namespace get configured-search",
				"set 'namespace' to \"configured-search\"",
			],
			wrangler: [
				"wrangler ai-search namespace get configured-search",
				"set 'namespace' to \"configured-search\"",
			],
		},
		{
			binding: { type: "agent_memory", namespace: "configured-memory" },
			status: 409,
			code: 1002,
			message: "Namespace already exists",
			cf: [
				"cf agent-memory get-namespace configured-memory",
				"set 'namespace' to \"configured-memory\"",
			],
			wrangler: [
				"wrangler agent-memory namespace get configured-memory",
				"set 'namespace' to \"configured-memory\"",
			],
		},
	] satisfies {
		binding: Binding;
		status: number;
		code: number;
		message: string;
		cf: string[];
		wrangler: string[];
	}[];

	describe.for(["cf", "wrangler"] as const)("%s", (cli) => {
		it.for(cases)(
			"shows how to resolve a $binding.type name conflict with the writeback setting reversed",
			async (testCase, { expect }) => {
				const { binding, status, code, message } = testCase;
				if (binding.type === "d1" || binding.type === "kv_namespace") {
					fetchResult.mockResolvedValueOnce([]);
				} else if (
					binding.type === "agent_memory" ||
					binding.type === "ai_search_namespace"
				) {
					fetchResult.mockRejectedValueOnce(
						new APIError({
							text: "Namespace not found",
							status: 404,
							telemetryMessage: false,
						})
					);
				}
				const cause = mockCreateError(status, code, message);
				const command =
					cli === "cf" ? "cf workers versions create" : "wrangler deploy";
				const attempt = provision(
					binding,
					command,
					cli === "wrangler",
					"RESOURCE"
				);

				await expect(attempt).rejects.toMatchObject({ cause });
				await expect(attempt).rejects.toThrow(
					'binding "RESOURCE" for Worker "test-worker"'
				);
				for (const guidance of testCase[cli]) {
					await expect(attempt).rejects.toThrow(guidance);
				}
			}
		);
	});

	it("preserves an unrelated create conflict", async ({ expect }) => {
		const error = mockCreateError(
			409,
			0,
			"The queue was modified concurrently"
		);
		await expect(provision({ type: "queue" }, "cf deploy", true)).rejects.toBe(
			error
		);
	});
});
