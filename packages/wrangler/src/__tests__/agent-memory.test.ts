import { UserError } from "@cloudflare/workers-utils";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import { afterEach, describe, it } from "vitest";
import { endEventLoop } from "./helpers/end-event-loop";
import { mockAccountId, mockApiToken } from "./helpers/mock-account-id";
import { mockConsoleMethods } from "./helpers/mock-console";
import { clearDialogs, mockConfirm } from "./helpers/mock-dialogs";
import { useMockIsTTY } from "./helpers/mock-istty";
import { createFetchResult, msw } from "./helpers/msw";
import { runWrangler } from "./helpers/run-wrangler";
import type { AgentMemoryNamespace } from "../agent-memory/client";

const TEST_NAMESPACE: AgentMemoryNamespace = {
	id: "01HNXYZ1234567890ABCDEFGH",
	name: "my-namespace",
	account_id: "some-account-id",
	created_at: "2024-01-01T00:00:00Z",
	updated_at: "2024-01-02T00:00:00Z",
};

describe("agent-memory help", () => {
	const std = mockConsoleMethods();
	runInTempDir();

	it("should show help text when no arguments are passed", async ({
		expect,
	}) => {
		await runWrangler("agent-memory");
		await endEventLoop();

		expect(std.err).toMatchInlineSnapshot(`""`);
		expect(std.out).toMatchInlineSnapshot(`
			"wrangler agent-memory

			🧠 Manage Agent Memory namespaces [private beta]

			COMMANDS
			  wrangler agent-memory namespace  Manage Agent Memory namespaces [private beta]

			GLOBAL FLAGS
			  -c, --config          Path to Wrangler configuration file  [string]
			      --cwd             Run as if Wrangler was started in the specified directory instead of the current working directory  [string]
			  -e, --env             Environment to use for operations, and for selecting .env and .dev.vars files  [string]
			      --env-file        Path to an .env file to load - can be specified multiple times - values from earlier files are overridden by values in later files  [array]
			  -h, --help            Show help  [boolean]
			      --install-skills  Install Cloudflare skills for detected AI coding agents before running the command  [boolean] [default: false]
			      --profile         Use a specific auth profile  [string]
			  -v, --version         Show version number  [boolean]"
		`);
	});

	it("should show help text for the namespace subcommand", async ({
		expect,
	}) => {
		await runWrangler("agent-memory namespace");
		await endEventLoop();

		expect(std.err).toMatchInlineSnapshot(`""`);
		expect(std.out).toMatchInlineSnapshot(`
			"wrangler agent-memory namespace

			Manage Agent Memory namespaces [private beta]

			COMMANDS
			  wrangler agent-memory namespace create <namespace>       Create a new Agent Memory namespace [private beta]
			  wrangler agent-memory namespace list                     List all Agent Memory namespaces associated with your account [private beta]
			  wrangler agent-memory namespace get <namespace_name>     Get details for a given Agent Memory namespace [private beta]
			  wrangler agent-memory namespace delete <namespace_name>  Delete a given Agent Memory namespace [private beta]

			GLOBAL FLAGS
			  -c, --config          Path to Wrangler configuration file  [string]
			      --cwd             Run as if Wrangler was started in the specified directory instead of the current working directory  [string]
			  -e, --env             Environment to use for operations, and for selecting .env and .dev.vars files  [string]
			      --env-file        Path to an .env file to load - can be specified multiple times - values from earlier files are overridden by values in later files  [array]
			  -h, --help            Show help  [boolean]
			      --install-skills  Install Cloudflare skills for detected AI coding agents before running the command  [boolean] [default: false]
			      --profile         Use a specific auth profile  [string]
			  -v, --version         Show version number  [boolean]"
		`);
	});
});

describe("agent-memory namespace commands", () => {
	mockAccountId();
	mockApiToken();
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();
	const std = mockConsoleMethods();

	afterEach(() => {
		clearDialogs();
	});

	// ── create ────────────────────────────────────────────────────────────────

	it("should create a namespace", async ({ expect }) => {
		msw.use(
			http.post(
				"*/accounts/:accountId/agent-memory/namespaces",
				async ({ request }) => {
					const body = (await request.json()) as { name: string };
					expect(body.name).toBe("my-namespace");
					return HttpResponse.json(createFetchResult(TEST_NAMESPACE, true));
				},
				{ once: true }
			)
		);

		await runWrangler("agent-memory namespace create my-namespace");

		expect(std.out).toContain("✅ Created Agent Memory namespace");
		expect(std.out).toContain(TEST_NAMESPACE.id);
		expect(std.out).toContain(TEST_NAMESPACE.name);
		expect(std.err).toMatchInlineSnapshot(`""`);
	});

	it("should create a namespace and output JSON with --json", async ({
		expect,
	}) => {
		msw.use(
			http.post(
				"*/accounts/:accountId/agent-memory/namespaces",
				async ({ request }) => {
					const body = (await request.json()) as { name: string };
					expect(body.name).toBe("my-namespace");
					return HttpResponse.json(createFetchResult(TEST_NAMESPACE, true));
				},
				{ once: true }
			)
		);

		await runWrangler("agent-memory namespace create my-namespace --json");

		const parsed = JSON.parse(std.out);
		expect(parsed).toEqual(TEST_NAMESPACE);
		expect(std.err).toMatchInlineSnapshot(`""`);
	});

	// ── list ──────────────────────────────────────────────────────────────────

	it("should list namespaces in a table", async ({ expect }) => {
		msw.use(
			http.get(
				"*/accounts/:accountId/agent-memory/namespaces",
				() => {
					return HttpResponse.json(
						createFetchResult([TEST_NAMESPACE], true, [], [], {
							cursor: "",
							per_page: 20,
							total_count: 1,
						})
					);
				},
				{ once: true }
			)
		);

		await runWrangler("agent-memory namespace list");

		expect(std.out).toContain(TEST_NAMESPACE.id);
		expect(std.out).toContain(TEST_NAMESPACE.name);
		expect(std.err).toMatchInlineSnapshot(`""`);
	});

	it("should list namespaces as JSON with --json", async ({ expect }) => {
		msw.use(
			http.get(
				"*/accounts/:accountId/agent-memory/namespaces",
				() => {
					return HttpResponse.json(
						createFetchResult([TEST_NAMESPACE], true, [], [], {
							cursor: "",
							per_page: 20,
							total_count: 1,
						})
					);
				},
				{ once: true }
			)
		);

		await runWrangler("agent-memory namespace list --json");

		const parsed = JSON.parse(std.out);
		expect(parsed).toEqual([TEST_NAMESPACE]);
		expect(std.err).toMatchInlineSnapshot(`""`);
	});

	it("should print a message when no namespaces exist", async ({ expect }) => {
		msw.use(
			http.get(
				"*/accounts/:accountId/agent-memory/namespaces",
				() => {
					return HttpResponse.json(
						createFetchResult([], true, [], [], {
							cursor: "",
							per_page: 20,
							total_count: 0,
						})
					);
				},
				{ once: true }
			)
		);

		await runWrangler("agent-memory namespace list");

		expect(std.out).toContain("No Agent Memory namespaces found");
		expect(std.err).toMatchInlineSnapshot(`""`);
	});

	// ── get ───────────────────────────────────────────────────────────────────

	it("should get a namespace in a table", async ({ expect }) => {
		msw.use(
			http.get(
				`*/accounts/:accountId/agent-memory/namespaces/${TEST_NAMESPACE.name}`,
				() => {
					return HttpResponse.json(createFetchResult(TEST_NAMESPACE, true));
				},
				{ once: true }
			)
		);

		await runWrangler(`agent-memory namespace get ${TEST_NAMESPACE.name}`);

		expect(std.out).toContain(TEST_NAMESPACE.id);
		expect(std.out).toContain(TEST_NAMESPACE.name);
		expect(std.err).toMatchInlineSnapshot(`""`);
	});

	it("should get a namespace as JSON with --json", async ({ expect }) => {
		msw.use(
			http.get(
				`*/accounts/:accountId/agent-memory/namespaces/${TEST_NAMESPACE.name}`,
				() => {
					return HttpResponse.json(createFetchResult(TEST_NAMESPACE, true));
				},
				{ once: true }
			)
		);

		await runWrangler(
			`agent-memory namespace get ${TEST_NAMESPACE.name} --json`
		);

		const parsed = JSON.parse(std.out);
		expect(parsed).toEqual(TEST_NAMESPACE);
		expect(std.err).toMatchInlineSnapshot(`""`);
	});

	// ── delete ────────────────────────────────────────────────────────────────

	it("should delete a namespace after confirmation", async ({ expect }) => {
		setIsTTY(true);
		mockConfirm({
			text: `OK to delete the Agent Memory namespace "${TEST_NAMESPACE.name}"?`,
			result: true,
		});

		msw.use(
			http.delete(
				`*/accounts/:accountId/agent-memory/namespaces/${TEST_NAMESPACE.name}`,
				() => {
					return HttpResponse.json(createFetchResult(null, true));
				},
				{ once: true }
			)
		);

		await runWrangler(`agent-memory namespace delete ${TEST_NAMESPACE.name}`);

		expect(std.out).toContain(`✅ Deleted Agent Memory namespace`);
		expect(std.err).toMatchInlineSnapshot(`""`);
	});

	it("should cancel deletion when confirmation is declined", async ({
		expect,
	}) => {
		setIsTTY(true);
		mockConfirm({
			text: `OK to delete the Agent Memory namespace "${TEST_NAMESPACE.name}"?`,
			result: false,
		});

		await runWrangler(`agent-memory namespace delete ${TEST_NAMESPACE.name}`);

		expect(std.out).toContain("Deletion cancelled.");
		expect(std.err).toMatchInlineSnapshot(`""`);
	});

	it("should delete a namespace without confirmation when --force is passed", async ({
		expect,
	}) => {
		msw.use(
			http.delete(
				`*/accounts/:accountId/agent-memory/namespaces/${TEST_NAMESPACE.name}`,
				() => {
					return HttpResponse.json(createFetchResult(null, true));
				},
				{ once: true }
			)
		);

		await runWrangler(
			`agent-memory namespace delete ${TEST_NAMESPACE.name} --force`
		);

		expect(std.out).toContain(`✅ Deleted Agent Memory namespace`);
		expect(std.err).toMatchInlineSnapshot(`""`);
	});

	// ── user-caused errors ────────────────────────────────────────────────────
	// These are surfaced as UserErrors so they are not reported to Sentry.

	it("should throw a UserError when `get` hits a 404", async ({ expect }) => {
		msw.use(
			http.get(
				`*/accounts/:accountId/agent-memory/namespaces/${TEST_NAMESPACE.name}`,
				() => {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{ code: 1000, message: "namespace not found" },
						]),
						{ status: 404 }
					);
				},
				{ once: true }
			)
		);

		await expect(
			runWrangler(`agent-memory namespace get ${TEST_NAMESPACE.name}`)
		).rejects.toThrow(UserError);
		expect(std.err).toContain(
			`Agent Memory namespace "${TEST_NAMESPACE.name}" not found`
		);
	});

	it("should throw a UserError when `delete` hits a 404", async ({
		expect,
	}) => {
		msw.use(
			http.delete(
				`*/accounts/:accountId/agent-memory/namespaces/${TEST_NAMESPACE.name}`,
				() => {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{ code: 1000, message: "namespace not found" },
						]),
						{ status: 404 }
					);
				},
				{ once: true }
			)
		);

		await expect(
			runWrangler(
				`agent-memory namespace delete ${TEST_NAMESPACE.name} --force`
			)
		).rejects.toThrow(UserError);
		expect(std.err).toContain(
			`Agent Memory namespace "${TEST_NAMESPACE.name}" not found`
		);
	});

	it("should throw a UserError when `create` receives a 400 (invalid name)", async ({
		expect,
	}) => {
		msw.use(
			http.post(
				"*/accounts/:accountId/agent-memory/namespaces",
				() => {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{
								code: 1001,
								message:
									"namespace name must be 1-32 characters, alphanumeric with embedded hyphens",
							},
						]),
						{ status: 400 }
					);
				},
				{ once: true }
			)
		);

		await expect(
			runWrangler("agent-memory namespace create bad_name!")
		).rejects.toThrow(UserError);
		expect(std.err).toContain(
			`Failed to create Agent Memory namespace "bad_name!"`
		);
		expect(std.err).toContain(
			"namespace name must be 1-32 characters, alphanumeric with embedded hyphens"
		);
	});

	it("should throw a UserError when `create` receives a 409 (duplicate)", async ({
		expect,
	}) => {
		msw.use(
			http.post(
				"*/accounts/:accountId/agent-memory/namespaces",
				() => {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{ code: 10008, message: "namespace already exists" },
						]),
						{ status: 409 }
					);
				},
				{ once: true }
			)
		);

		await expect(
			runWrangler(`agent-memory namespace create ${TEST_NAMESPACE.name}`)
		).rejects.toThrow(UserError);
		expect(std.err).toContain(
			`Failed to create Agent Memory namespace "${TEST_NAMESPACE.name}"`
		);
		expect(std.err).toContain("namespace already exists");
	});
});
