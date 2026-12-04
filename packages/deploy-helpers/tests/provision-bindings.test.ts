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
			.toMatchInlineSnapshot(`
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

		const attempt = provision({ type: "r2_bucket", jurisdiction: "eu" }, false);
		await expect(attempt).rejects.toMatchObject({ cause });
		await expect(attempt).rejects.toMatchInlineSnapshot(`
			[Error: Couldn't provision R2 Bucket binding "FILES" for Worker "test-worker".
			The R2 Bucket "test-worker-files" already exists. A previous deploy may have created it before the Worker upload failed.

			Look for it with \`cli bucket get test-worker-files --region eu\`

			If this is the R2 Bucket you want, set 'bucket' to "test-worker-files" on the "FILES" binding in your project config. Otherwise, set a valid, unused name. Then retry your command.]
		`);
	});

	it("preserves an R2 internal error even when it mentions a duplicate", async ({
		expect,
	}) => {
		fetchResult.mockResolvedValueOnce({ buckets: [] });
		const error = mockCreateError(500, 10001, "Bucket already exists.");

		await expect(provision({ type: "r2_bucket" }, true)).rejects.toBe(error);
	});

	it("shows the D1 database ID in the recovery message", async ({ expect }) => {
		fetchResult.mockResolvedValueOnce([
			{ name: "test-worker-db", uuid: "existing-db-id" },
		]);
		const cause = mockCreateError(
			409,
			7502,
			"Database with name: 'test-worker-db' already exists"
		);

		const attempt = provision({ type: "d1" }, false, "DB");
		await expect(attempt).rejects.toMatchObject({ cause });
		await expect(attempt).rejects.toMatchInlineSnapshot(`
			[Error: Couldn't provision D1 Database binding "DB" for Worker "test-worker".
			The D1 Database "test-worker-db" already exists. A previous deploy may have created it before the Worker upload failed.
			Existing resource ID: \`existing-db-id\`

			Look for it with \`cli resource get test-worker-db\`

			If this is the D1 Database you want, set 'name' to "test-worker-db" on the "DB" binding in your project config. Otherwise, set a valid, unused name. Then retry your command.]
		`);
	});

	it("shows which KV namespace ID to copy when the listing has a match", async ({
		expect,
	}) => {
		fetchResult.mockResolvedValueOnce([
			{ title: "another-namespace", id: "another-kv-id" },
			{ title: "test-worker-state", id: "existing-kv-id" },
		]);
		const cause = mockCreateError(
			400,
			10014,
			"A namespace with this account ID and title already exists"
		);

		const attempt = provision({ type: "kv_namespace" }, false, "STATE");
		await expect(attempt).rejects.toMatchObject({ cause });
		await expect(attempt).rejects.toMatchInlineSnapshot(`
			[Error: Couldn't provision KV Namespace binding "STATE" for Worker "test-worker".
			The KV Namespace "test-worker-state" already exists. A previous deploy may have created it before the Worker upload failed.
			Existing resource ID: \`existing-kv-id\`

			Look for it with \`cli kv list\`

			If this is the resource you want, set 'id' on the "STATE" binding in your project config to the ID above. To use a new resource, create one with an unused name using \`cli kv create <new-title>\` and set 'id' to the returned ID. Then retry your command.]
		`);
	});

	it("explains how to find the KV ID when the listing has no match", async ({
		expect,
	}) => {
		fetchResult.mockResolvedValueOnce([
			{ title: "another-namespace", id: "another-kv-id" },
		]);
		mockCreateError(400, 10014, "A namespace with this title already exists");

		await expect(provision({ type: "kv_namespace" }, true, "STATE")).rejects
			.toMatchInlineSnapshot(`
			[Error: Couldn't provision KV Namespace binding "STATE" for Worker "test-worker".
			The KV Namespace "test-worker-state" already exists. A previous deploy may have created it before the Worker upload failed.

			Look for it with \`cli kv list\`

			If this is the resource you want, set 'id' on the "STATE" binding in your project config to its ID. To use a new resource, create one with an unused name using \`cli kv create <new-title>\` and set 'id' to the returned ID. Then retry your command.]
		`);
		expect(fetchResult).toHaveBeenCalledTimes(3);
	});

	it("shows the Queue ID in the recovery message", async ({ expect }) => {
		fetchPagedListResult.mockResolvedValueOnce([
			{ queue_name: "test-worker-jobs", queue_id: "existing-queue-id" },
		]);
		const cause = mockCreateError(
			409,
			11009,
			"Queue name 'test-worker-jobs' is already taken."
		);

		const attempt = provision({ type: "queue" }, false, "JOBS");
		await expect(attempt).rejects.toMatchObject({ cause });
		await expect(attempt).rejects.toMatchInlineSnapshot(`
			[Error: Couldn't provision Queue binding "JOBS" for Worker "test-worker".
			The Queue "test-worker-jobs" already exists. A previous deploy may have created it before the Worker upload failed.
			Existing resource ID: \`existing-queue-id\`

			Look for it with \`cli resource get test-worker-jobs\`

			If this is the Queue you want, set 'name' to "test-worker-jobs" on the "JOBS" binding in your project config. Otherwise, set a valid, unused name. Then retry your command.]
		`);
	});

	it("explains invalid or already used dispatch namespace names", async ({
		expect,
	}) => {
		fetchPagedListResult.mockResolvedValueOnce([
			{
				namespace_name: "test-worker-dispatch",
				namespace_id: "existing-dispatch-id",
			},
		]);
		const cause = mockCreateError(
			400,
			100120,
			"Invalid dispatch namespace name."
		);

		const attempt = provision(
			{ type: "dispatch_namespace" },
			false,
			"DISPATCH"
		);
		await expect(attempt).rejects.toMatchObject({ cause });
		await expect(attempt).rejects.toMatchInlineSnapshot(`
			[Error: Couldn't provision Dispatch Namespace binding "DISPATCH" for Worker "test-worker".
			The dispatch namespace name "test-worker-dispatch" is invalid or already in use.
			Existing resource ID: \`existing-dispatch-id\`

			Look for it with \`cli resource get test-worker-dispatch\`

			If this is the Dispatch Namespace you want, set 'name' to "test-worker-dispatch" on the "DISPATCH" binding in your project config. Otherwise, set a valid, unused name. Then retry your command.]
		`);
	});

	function mockNamespaceNotFound() {
		fetchResult.mockRejectedValueOnce(
			new APIError({
				text: "Namespace not found",
				status: 404,
				telemetryMessage: false,
			})
		);
	}

	it("shows the configured AI Search namespace in the recovery message", async ({
		expect,
	}) => {
		mockNamespaceNotFound();
		const cause = mockCreateError(409, 7064, "namespace_already_exists");

		const attempt = provision(
			{ type: "ai_search_namespace", namespace: "configured-search" },
			false,
			"SEARCH"
		);
		await expect(attempt).rejects.toMatchObject({ cause });
		await expect(attempt).rejects.toMatchInlineSnapshot(`
			[Error: Couldn't provision AI Search Namespace binding "SEARCH" for Worker "test-worker".
			The AI Search Namespace "configured-search" already exists. A previous deploy may have created it before the Worker upload failed.

			Look for it with \`cli resource get configured-search\`

			If this is the AI Search Namespace you want, set 'name' to "configured-search" on the "SEARCH" binding in your project config. Otherwise, set a valid, unused name. Then retry your command.]
		`);
	});

	it("shows the configured Agent Memory namespace in the recovery message", async ({
		expect,
	}) => {
		mockNamespaceNotFound();
		const cause = mockCreateError(409, 10008, "Namespace already exists");

		const attempt = provision(
			{ type: "agent_memory", namespace: "configured-memory" },
			false,
			"MEMORY"
		);
		await expect(attempt).rejects.toMatchObject({ cause });
		await expect(attempt).rejects.toMatchInlineSnapshot(`
			[Error: Couldn't provision Agent Memory binding "MEMORY" for Worker "test-worker".
			The Agent Memory "configured-memory" already exists. A previous deploy may have created it before the Worker upload failed.

			Look for it with \`cli resource get configured-memory\`

			If this is the Agent Memory you want, set 'name' to "configured-memory" on the "MEMORY" binding in your project config. Otherwise, set a valid, unused name. Then retry your command.]
		`);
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
