import { APIError } from "@cloudflare/workers-utils";
import { normalizeAndValidateConfig } from "@cloudflare/workers-utils/config";
import { beforeEach, describe, it, vi } from "vitest";
import { provisionBindings } from "../src/deploy/helpers/provision-bindings";
import { initDeployHelpersContext } from "../src/shared/context";
import type { ProvisioningRecovery } from "../src/deploy/helpers/provision-bindings";
import type { Binding, FetchResultFetcher } from "@cloudflare/workers-utils";

const nameBasedRecovery = {
	inspectCommand: (name: string) => `cli resource get ${name}`,
	setting: "name",
};
const provisioningRecovery: ProvisioningRecovery = {
	d1: nameBasedRecovery,
	kv_namespace: {
		inspectCommand: () => "cli kv list",
		createCommand: "cli kv create <new-title>",
		setting: "id",
	},
	r2_bucket: {
		inspectCommand: (name, jurisdiction) =>
			jurisdiction
				? `cli bucket get ${name} --region ${jurisdiction}`
				: `cli bucket get ${name}`,
		setting: "bucket",
	},
	queue: nameBasedRecovery,
	dispatch_namespace: nameBasedRecovery,
	ai_search_namespace: nameBasedRecovery,
	agent_memory: nameBasedRecovery,
};

describe("provisioning name conflicts", () => {
	const fetchResult = vi.fn<FetchResultFetcher>();
	const fetchPagedListResult = vi.fn();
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
			fetchPagedListResult,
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
		fetchPagedListResult.mockResolvedValue([]);
	});

	function provision(
		binding: Binding,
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
				skipConfigWriteback,
				d1ListCommand: "d1 list",
				d1DeleteCommand: "d1 delete",
				provisioningRecovery,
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

		await expect(provision({ type: "r2_bucket" }, true)).rejects
			.toThrowErrorMatchingInlineSnapshot(`
			[Error: Couldn't provision R2 Bucket binding "FILES" for Worker "test-worker".
			The R2 Bucket "test-worker-files" already exists. A previous deploy may have created it before the Worker upload failed.

			Look for it with \`cli bucket get test-worker-files\`

			If this is the R2 Bucket you want, set 'bucket' to "test-worker-files" on the "FILES" binding in your project config. Otherwise, set a valid, unused name. Then retry your command.]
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
			true
		);
		expect(fetchResult).toHaveBeenCalledTimes(2);
		expect(fetchResult).toHaveBeenLastCalledWith(
			config,
			"/accounts/account-id/r2/buckets/test-worker-files",
			{ method: "GET", headers: {} }
		);
	});

	it("passes the bucket jurisdiction to the configured command", async ({
		expect,
	}) => {
		fetchResult.mockResolvedValueOnce({ buckets: [] });
		const cause = mockCreateError(409, 10004, "Bucket already exists.");

		await expect(
			provision({ type: "r2_bucket", jurisdiction: "eu" }, false)
		).rejects.toMatchObject({
			cause,
			message: expect.stringContaining(
				"Look for it with `cli bucket get test-worker-files --region eu`"
			),
		});
	});

	it("preserves an R2 internal error even when it mentions a duplicate", async ({
		expect,
	}) => {
		fetchResult.mockResolvedValueOnce({ buckets: [] });
		const error = mockCreateError(500, 10001, "Bucket already exists.");

		await expect(provision({ type: "r2_bucket" }, true)).rejects.toBe(error);
	});

	const cases = [
		{
			binding: { type: "d1" },
			status: 409,
			code: 7502,
			message: "Database with name: 'test-worker-resource' already exists",
			listedResources: [
				{ name: "test-worker-resource", uuid: "existing-db-id" },
			],
			guidance: [
				"Existing resource ID: `existing-db-id`",
				"Look for it with `cli resource get test-worker-resource`",
				"set 'name' to \"test-worker-resource\"",
			],
		},
		{
			binding: { type: "kv_namespace" },
			status: 400,
			code: 10014,
			message: "A namespace with this account ID and title already exists",
			listedResources: [
				{ title: "another-namespace", id: "another-kv-id" },
				{ title: "test-worker-resource", id: "existing-kv-id" },
			],
			guidance: [
				"Existing resource ID: `existing-kv-id`",
				"Look for it with `cli kv list`",
				"set 'id' on the \"RESOURCE\" binding in your project config to the ID above",
				"using `cli kv create <new-title>`",
			],
		},
		{
			binding: { type: "queue" },
			status: 409,
			code: 11009,
			message: "Queue name 'test-worker-resource' is already taken.",
			listedResources: [
				{ queue_name: "test-worker-resource", queue_id: "existing-queue-id" },
			],
			guidance: [
				"Existing resource ID: `existing-queue-id`",
				"Look for it with `cli resource get test-worker-resource`",
			],
		},
		{
			binding: { type: "dispatch_namespace" },
			status: 400,
			code: 100120,
			message: "Invalid dispatch namespace name.",
			listedResources: [
				{
					namespace_name: "test-worker-resource",
					namespace_id: "existing-dispatch-id",
				},
			],
			guidance: [
				'The dispatch namespace name "test-worker-resource" is invalid or already in use.',
				"Existing resource ID: `existing-dispatch-id`",
				"Look for it with `cli resource get test-worker-resource`",
			],
		},
		{
			binding: { type: "ai_search_namespace", namespace: "configured-search" },
			status: 409,
			code: 7064,
			message: "namespace_already_exists",
			guidance: ["Look for it with `cli resource get configured-search`"],
		},
		{
			binding: { type: "agent_memory", namespace: "configured-memory" },
			status: 409,
			code: 10008,
			message: "Namespace already exists",
			guidance: ["Look for it with `cli resource get configured-memory`"],
		},
	] satisfies {
		binding: Binding;
		status: number;
		code: number;
		message: string;
		listedResources?: Record<string, string>[];
		guidance: string[];
	}[];

	it.for(cases)(
		"shows how to resolve a $binding.type name conflict",
		async (
			{ binding, status, code, message, listedResources, guidance },
			{ expect }
		) => {
			if (binding.type === "d1" || binding.type === "kv_namespace") {
				fetchResult.mockResolvedValueOnce(listedResources);
			} else if (
				binding.type === "queue" ||
				binding.type === "dispatch_namespace"
			) {
				fetchPagedListResult.mockResolvedValueOnce(listedResources);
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
			const attempt = provision(binding, false, "RESOURCE");

			await expect(attempt).rejects.toMatchObject({ cause });
			await expect(attempt).rejects.toThrow(
				'binding "RESOURCE" for Worker "test-worker"'
			);
			await expect(attempt).rejects.toThrow("Then retry your command.");
			for (const line of guidance) {
				await expect(attempt).rejects.toThrow(line);
			}
		}
	);

	it("explains how to find the KV ID when the listing has no match", async ({
		expect,
	}) => {
		fetchResult.mockResolvedValueOnce([
			{ title: "another-namespace", id: "another-kv-id" },
		]);
		mockCreateError(400, 10014, "A namespace with this title already exists");

		const attempt = provision({ type: "kv_namespace" }, true);
		await expect(attempt).rejects.toThrow("Look for it with `cli kv list`");
		await expect(attempt).rejects.toThrow("in your project config to its ID");
		await expect(attempt).rejects.not.toThrow("Existing resource ID:");
		expect(fetchResult).toHaveBeenCalledTimes(3);
	});

	it("preserves an unrelated create conflict", async ({ expect }) => {
		const error = mockCreateError(
			409,
			0,
			"A consumer with that name already exists"
		);
		await expect(provision({ type: "queue" }, true)).rejects.toBe(error);
	});

	it.for([400, 500])(
		"preserves a D1 HTTP %s error with code 7502",
		async (status, { expect }) => {
			fetchResult.mockResolvedValueOnce([]);
			const error = mockCreateError(
				status,
				7502,
				"Database with name: 'test-worker-files' already exists"
			);
			await expect(provision({ type: "d1" }, true)).rejects.toBe(error);
		}
	);

	it("preserves a Flagship app creation error", async ({ expect }) => {
		const error = mockCreateError(409, 0, "App already exists");
		await expect(provision({ type: "flagship" }, true)).rejects.toBe(error);
	});
});
