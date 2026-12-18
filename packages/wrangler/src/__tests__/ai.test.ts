import fs from "node:fs";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { endEventLoop } from "./helpers/end-event-loop";
import { mockAccountId, mockApiToken } from "./helpers/mock-account-id";
import { mockConsoleMethods } from "./helpers/mock-console";
import { clearDialogs } from "./helpers/mock-dialogs";
import { useMockIsTTY } from "./helpers/mock-istty";
import { createFetchResult, msw } from "./helpers/msw";
import { runWrangler } from "./helpers/run-wrangler";

describe("ai help", () => {
	const std = mockConsoleMethods();
	runInTempDir();

	it("should show help when no argument is passed", async ({ expect }) => {
		await runWrangler("ai");
		await endEventLoop();

		expect(std.out).toMatchInlineSnapshot(`
			"wrangler ai

			🤖 Manage AI models

			COMMANDS
			  wrangler ai models    Manage AI models
			  wrangler ai finetune  Interact with finetune files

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

	it("should show help when an invalid argument is passed", async ({
		expect,
	}) => {
		await expect(() => runWrangler("ai asdf")).rejects.toThrow(
			"Unknown argument: asdf"
		);

		expect(std.err).toMatchInlineSnapshot(`
		"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mUnknown argument: asdf[0m

		"
	`);
		expect(std.out).toMatchInlineSnapshot(`
			"
			wrangler ai

			🤖 Manage AI models

			COMMANDS
			  wrangler ai models    Manage AI models
			  wrangler ai finetune  Interact with finetune files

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

	it("should show models help", async ({ expect }) => {
		await runWrangler("ai models --help");
		await endEventLoop();

		expect(std.out).toMatchInlineSnapshot(`
			"wrangler ai models

			Manage AI models

			COMMANDS
			  wrangler ai models list            List catalog models
			  wrangler ai models schema <model>  Get model schema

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

	it("should show schema help without model list flags", async ({ expect }) => {
		await runWrangler("ai models schema --help");
		await endEventLoop();

		expect(std.out).toMatchInlineSnapshot(`
			"wrangler ai models schema <model>

			Get model schema

			POSITIONALS
			  model  The model to fetch a schema for  [string] [required]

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

describe("ai commands", () => {
	mockAccountId();
	mockApiToken();
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();

	const std = mockConsoleMethods();

	beforeEach(() => {
		setIsTTY(true);
	});

	afterEach(() => {
		clearDialogs();
	});

	it("should handle finetune list", async ({ expect }) => {
		mockAIListFinetuneRequest();
		await runWrangler("ai finetune list");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			┌─┬─┬─┐
			│ finetune_id │ name │ description │
			├─┼─┼─┤
			│ 4d73459a-0000-4688-0000-b19fbb0e0fa5 │ instruct-demo1 │ │
			├─┼─┼─┤
			│ 55fc22b4-0000-4420-0000-25263a283b6a │ instruct-demo2 │ │
			├─┼─┼─┤
			│ 8901ff50-0000-408f-0000-8e9ea1d4eb39 │ instruct-demo3 │ │
			├─┼─┼─┤
			│ a18b81d0-0000-4891-0000-6fb8c8268142 │ instruct-demo4 │ │
			├─┼─┼─┤
			│ c4651c92-0000-49a4-0000-e26e57d108ca │ instruct-demo5 │ │
			├─┼─┼─┤
			│ f70cece8-0000-40e6-0000-81b97273d745 │ instruct-demo6 │ │
			└─┴─┴─┘"
		`);
	});

	it("should handle model list", async ({ expect }) => {
		mockAISearchRequest();
		await runWrangler("ai models list");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			┌─┬─┬─┬─┐
			│ model │ name │ description │ task │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			└─┴─┴─┴─┘"
		`);
	});

	it("should handle legacy model list", async ({ expect }) => {
		mockAISearchRequest();
		await runWrangler("ai models");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			┌─┬─┬─┬─┐
			│ model │ name │ description │ task │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			└─┴─┴─┴─┘"
		`);
	});

	it("should query model list with filters", async ({ expect }) => {
		const requests = mockAISearchRequest();
		await runWrangler(
			'ai models list --search resnet --task "Image Classification" --author cloudflare --source 1 --hide-experimental --json'
		);

		expect(requests).toHaveLength(1);
		const searchParams = new URL(requests[0].url).searchParams;
		expect(searchParams.get("per_page")).toBe("50");
		expect(searchParams.get("page")).toBe("1");
		expect(searchParams.get("search")).toBe("resnet");
		expect(searchParams.get("task")).toBe("Image Classification");
		expect(searchParams.get("author")).toBe("cloudflare");
		expect(searchParams.get("source")).toBe("1");
		expect(searchParams.get("hide_experimental")).toBe("true");
		expect(std.out).toContain("@cloudflare/resnet50");
	});

	it("should handle model schema", async ({ expect }) => {
		const requests = mockAISchemaRequest();
		await runWrangler('ai models schema "@cloudflare/resnet50"');

		expect(requests).toHaveLength(1);
		const searchParams = new URL(requests[0].url).searchParams;
		expect(searchParams.get("model")).toBe("@cloudflare/resnet50");
		expect(std.out).toMatchInlineSnapshot(`
			"{
			    "input": {
			        "type": "object",
			        "properties": {
			            "image": {
			                "type": "string",
			                "format": "binary"
			            }
			        }
			    },
			    "output": {
			        "type": "array",
			        "items": {
			            "type": "object"
			        }
			    }
			}"
		`);
	});

	it("should truncate model description", async ({ expect }) => {
		const original = process.stdout.columns;
		// Arbitrary fixed value for testing
		process.stdout.columns = 186;

		mockAIOverflowRequest();
		await runWrangler("ai models list");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			┌─┬─┬─┬─┐
			│ model │ name │ description │ task │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ overflowoverflowoverflowoverflowoverflowoverflowoverflowoverflowoverflowoverflowoverflowoverflowover... │ Image Classification │
			└─┴─┴─┴─┘"
		`);
		process.stdout.columns = original;
	});

	it("should paginate results", async ({ expect }) => {
		const original = process.stdout.columns;
		// Arbitrary fixed value for testing
		process.stdout.columns = 186;
		mockAIPaginatedRequest();
		await runWrangler("ai models list");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			┌─┬─┬─┬─┐
			│ model │ name │ description │ task │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ │ Image Classification │
			├─┼─┼─┼─┤
			│ 429b9e8b-d99e-44de-91ad-706cf8183658 │ @cloudflare/embeddings_bge_large_en │ second page │ │
			├─┼─┼─┼─┤
			│ 7f9a76e1-d120-48dd-a565-101d328bbb02 │ @cloudflare/resnet50 │ second page │ Image Classification │
			└─┴─┴─┴─┘"
		`);
		process.stdout.columns = original;
	});
});

/** Create a mock handler for AI API */
function mockAIListFinetuneRequest() {
	msw.use(
		http.get(
			"*/accounts/:accountId/ai/finetunes",
			() => {
				return HttpResponse.json(
					createFetchResult(
						[
							{
								id: "4d73459a-0000-4688-0000-b19fbb0e0fa5",
								name: "instruct-demo1",
								description: "",
							},
							{
								id: "55fc22b4-0000-4420-0000-25263a283b6a",
								name: "instruct-demo2",
								description: "",
							},
							{
								id: "8901ff50-0000-408f-0000-8e9ea1d4eb39",
								name: "instruct-demo3",
								description: "",
							},
							{
								id: "a18b81d0-0000-4891-0000-6fb8c8268142",
								name: "instruct-demo4",
								description: "",
							},
							{
								id: "c4651c92-0000-49a4-0000-e26e57d108ca",
								name: "instruct-demo5",
								description: "",
							},
							{
								id: "f70cece8-0000-40e6-0000-81b97273d745",
								name: "instruct-demo6",
								description: "",
							},
						],
						true
					)
				);
			},
			{ once: true }
		)
	);
}

function mockAISearchRequest() {
	const requests: Request[] = [];
	msw.use(
		http.get(
			"*/accounts/:accountId/ai/models/search",
			({ request }) => {
				requests.push(request);
				return HttpResponse.json(
					createFetchResult(
						[
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
						],
						true
					)
				);
			},
			{ once: true }
		)
	);
	return requests;
}

function mockAISchemaRequest() {
	const requests: Request[] = [];
	msw.use(
		http.get(
			"*/accounts/:accountId/ai/models/schema",
			({ request }) => {
				requests.push(request);
				return HttpResponse.json(
					createFetchResult(
						{
							input: {
								type: "object",
								properties: {
									image: {
										type: "string",
										format: "binary",
									},
								},
							},
							output: {
								type: "array",
								items: {
									type: "object",
								},
							},
						},
						true
					)
				);
			},
			{ once: true }
		)
	);
	return requests;
}

function mockAIOverflowRequest() {
	msw.use(
		http.get(
			"*/accounts/:accountId/ai/models/search",
			() => {
				return HttpResponse.json(
					createFetchResult(
						[
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description:
									"overflowoverflowoverflowoverflowoverflowoverflowoverflowoverflowoverflowoverflowoverflowoverflowoverflowoverflowoverflow",
							},
						],
						true
					)
				);
			},
			{ once: true }
		)
	);
}

function mockAIPaginatedRequest() {
	msw.use(
		http.get(
			"*/accounts/:accountId/ai/models/search",
			() => {
				return HttpResponse.json(
					createFetchResult(
						[
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: null,
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: null,
							},
						],
						true
					)
				);
			},
			{ once: true }
		),
		http.get(
			"*/accounts/:accountId/ai/models/search?per_page=50&page=2",
			() => {
				return HttpResponse.json(
					createFetchResult(
						[
							{
								id: "429b9e8b-d99e-44de-91ad-706cf8183658",
								source: 1,
								task: null,
								tags: [],
								name: "@cloudflare/embeddings_bge_large_en",
								description: "second page",
							},
							{
								id: "7f9a76e1-d120-48dd-a565-101d328bbb02",
								source: 1,
								task: {
									id: "00cd182b-bf30-4fc4-8481-84a3ab349657",
									name: "Image Classification",
									description: null,
								},
								tags: [],
								name: "@cloudflare/resnet50",
								description: "second page",
							},
						],
						true
					)
				);
			},
			{ once: true }
		)
	);
}

describe("ai finetune create", () => {
	mockAccountId();
	mockApiToken();
	runInTempDir();
	const std = mockConsoleMethods();
	const MODEL = "@cf/mistral/mistral-7b-instruct-v0.2-lora";

	function writeAssets() {
		fs.mkdirSync("assets");
		fs.writeFileSync("assets/adapter_config.json", "{}");
		fs.writeFileSync("assets/adapter_model.safetensors", "data");
	}

	/** Mocks the create and upload endpoints, recording which files get uploaded. */
	function mockFinetuneApi({ failUpload = false } = {}) {
		const requests = { created: 0, uploaded: [] as string[] };
		msw.use(
			http.post("*/accounts/:accountId/ai/finetunes", () => {
				requests.created++;
				return HttpResponse.json(
					createFetchResult({ id: "ft-id-123", name: "my-ft", description: "" })
				);
			}),
			http.post(
				"*/accounts/:accountId/ai/finetunes/:id/finetune-assets",
				async ({ request, params }) => {
					if (failUpload) {
						return HttpResponse.json(
							createFetchResult(null, false, [
								{ code: 1000, message: "upload failed" },
							]),
							{ status: 500 }
						);
					}
					// eslint-disable-next-line @typescript-eslint/no-deprecated -- formData() is the standard Web API; only deprecated on undici's server-side types
					const form = await request.formData();
					requests.uploaded.push(`${params.id}:${form.get("file_name")}`);
					return HttpResponse.json(createFetchResult(null));
				}
			)
		);
		return requests;
	}

	it("should create the finetune and upload both assets", async ({
		expect,
	}) => {
		writeAssets();
		const requests = mockFinetuneApi();
		await runWrangler(`ai finetune create ${MODEL} my-ft ./assets`);
		expect(requests.created).toBe(1);
		expect(requests.uploaded.sort()).toEqual([
			"ft-id-123:adapter_config.json",
			"ft-id-123:adapter_model.safetensors",
		]);
		expect(std.out).toContain(
			'✅ Assets uploaded, finetune "my-ft" is ready to use.'
		);
		expect(std.err).toBe("");
	});

	it("should not create a finetune when the folder does not exist", async ({
		expect,
	}) => {
		const requests = mockFinetuneApi();
		await expect(
			runWrangler(`ai finetune create ${MODEL} my-ft ./does-not-exist`)
		).rejects.toThrow("🚨 Folder does not exist: Error: ENOENT");
		expect(requests.created).toBe(0);
	});

	it("should not create a finetune when assets are missing", async ({
		expect,
	}) => {
		fs.mkdirSync("assets");
		fs.writeFileSync("assets/adapter_config.json", "{}");
		const requests = mockFinetuneApi();
		await expect(
			runWrangler(`ai finetune create ${MODEL} my-ft ./assets`)
		).rejects.toThrowErrorMatchingInlineSnapshot(
			`[Error: 🚨 Asset missing. Required assets: adapter_config.json, adapter_model.safetensors]`
		);
		expect(requests.created).toBe(0);
	});

	it("should surface the API error when the finetune cannot be created", async ({
		expect,
	}) => {
		writeAssets();
		msw.use(
			http.post("*/accounts/:accountId/ai/finetunes", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 1000, message: "create failed" },
					]),
					{ status: 400 }
				)
			)
		);
		await expect(
			runWrangler(`ai finetune create ${MODEL} my-ft ./assets`)
		).rejects.toThrowErrorMatchingInlineSnapshot(
			`[APIError: A request to the Cloudflare API (/accounts/some-account-id/ai/finetunes) failed.]`
		);
	});

	it("should name the created finetune when an upload fails without an API error", async ({
		expect,
	}) => {
		writeAssets();
		msw.use(
			http.post("*/accounts/:accountId/ai/finetunes", () =>
				HttpResponse.json(
					createFetchResult({ id: "ft-id-123", name: "my-ft", description: "" })
				)
			),
			http.post("*/accounts/:accountId/ai/finetunes/:id/finetune-assets", () =>
				HttpResponse.error()
			)
		);
		// Upload order follows the directory listing, so don't assert which file failed.
		await expect(
			runWrangler(`ai finetune create ${MODEL} my-ft ./assets`)
		).rejects.toThrow(
			/^🚨 Couldn't upload file "assets[\\/]adapter_\w+\.\w+": TypeError: Failed to fetch\nThe finetune "my-ft" \(id: ft-id-123\) was created, but uploading its assets failed\.$/
		);
	});

	it("should name the created finetune when reading an asset fails", async ({
		expect,
		onTestFinished,
	}) => {
		writeAssets();
		const requests = mockFinetuneApi();
		const readFileSync = fs.readFileSync;
		const readSpy = vi.spyOn(fs, "readFileSync");
		onTestFinished(() => readSpy.mockRestore());
		readSpy.mockImplementation(((
			filePath: fs.PathOrFileDescriptor,
			...args: unknown[]
		) => {
			if (String(filePath).endsWith("adapter_model.safetensors")) {
				throw Object.assign(
					new Error(
						`ENOENT: no such file or directory, open '${String(filePath)}'`
					),
					{ code: "ENOENT", path: String(filePath) }
				);
			}
			return (readFileSync as (...a: unknown[]) => unknown)(filePath, ...args);
		}) as typeof fs.readFileSync);
		await expect(
			runWrangler(`ai finetune create ${MODEL} my-ft ./assets`)
		).rejects.toThrow();
		expect(requests.created).toBe(1);
		expect(std.err).toContain(
			'The finetune "my-ft" (id: ft-id-123) was created, but uploading its assets failed.'
		);
	});

	it("should name the created finetune when an upload fails", async ({
		expect,
	}) => {
		writeAssets();
		const requests = mockFinetuneApi({ failUpload: true });
		await expect(
			runWrangler(`ai finetune create ${MODEL} my-ft ./assets`)
		).rejects.toThrow();
		expect(requests.created).toBe(1);
		expect(std.err).toMatchInlineSnapshot(`
			"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mA request to the Cloudflare API (/accounts/some-account-id/ai/finetunes/ft-id-123/finetune-assets) failed.[0m

			  upload failed [code: 1000]
			  The finetune "my-ft" (id: ft-id-123) was created, but uploading its assets failed.

			  If you think this is a bug, please open an issue at:
			  [4mhttps://github.com/cloudflare/workers-sdk/issues/new/choose[0m

			"
		`);
	});
});
