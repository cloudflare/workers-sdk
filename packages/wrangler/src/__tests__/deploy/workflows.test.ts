import * as fs from "node:fs";
import { getInstalledPackageVersion } from "@cloudflare/autoconfig";
import {
	WORKFLOW_CRON_REQUIRES_PAID_PLAN_CODE,
	WORKFLOW_JURISDICTION_IMMUTABLE_CODE,
} from "@cloudflare/deploy-helpers";
import {
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { WORKFLOW_NOT_FOUND_CODE } from "../../deploy/check-workflow-conflicts";
import { clearOutputFilePath } from "../../output";
import { mockAccountId, mockApiToken } from "../helpers/mock-account-id";
import { mockConsoleMethods } from "../helpers/mock-console";
import { clearDialogs, mockConfirm } from "../helpers/mock-dialogs";
import { useMockIsTTY } from "../helpers/mock-istty";
import { mockUploadWorkerRequest } from "../helpers/mock-upload-worker";
import { mockGetSettings } from "../helpers/mock-worker-settings";
import { mockSubDomainRequest } from "../helpers/mock-workers-subdomain";
import { createFetchResult, msw } from "../helpers/msw";
import { mswListNewDeploymentsLatestFull } from "../helpers/msw/handlers/versions";
import { runWrangler } from "../helpers/run-wrangler";
import {
	mockDeploymentsListRequest,
	mockLastDeploymentRequest,
	mockPatchScriptSettings,
} from "./helpers";
import type { EventTrigger } from "@cloudflare/workers-utils/config";
import type { ExpectStatic } from "vitest";

vi.mock("command-exists");

vi.mock("../../package-manager", async (importOriginal) => ({
	...(await importOriginal()),
	sniffUserAgent: () => "npm",
	getPackageManager() {
		return {
			type: "npm",
			npx: "npx",
		};
	},
}));

vi.mock("@cloudflare/autoconfig", async (importOriginal) => ({
	...(await importOriginal()),
	runAutoConfig: vi.fn(),
	getInstalledPackageVersion: vi.fn(),
}));
vi.mock("@cloudflare/cli-shared-helpers/command");

describe("deploy", () => {
	mockAccountId();
	mockApiToken();
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();
	const std = mockConsoleMethods();

	beforeEach(() => {
		vi.stubGlobal("setTimeout", (fn: () => void) => {
			setImmediate(fn);
		});
		setIsTTY(true);
		mockLastDeploymentRequest();
		mockDeploymentsListRequest();
		mockPatchScriptSettings();
		mockGetSettings();
		msw.use(...mswListNewDeploymentsLatestFull);
		// Pretend all R2 buckets exist for the purposes of deployment testing.
		// Otherwise, wrangler deploy would try to provision them. The provisioning
		// behaviour is tested in provision.test.ts
		msw.use(
			http.get("*/accounts/:accountId/r2/buckets/:bucketName", async () => {
				return HttpResponse.json(createFetchResult({}));
			}),
			http.get(
				"*/accounts/:accountId/workers/scripts/:scriptName/secrets",
				() => HttpResponse.json(createFetchResult([]))
			)
		);
		vi.mocked(getInstalledPackageVersion).mockReturnValue(undefined);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		clearDialogs();
		clearOutputFilePath();
	});

	describe("workflows", () => {
		function mockDeployWorkflow(
			expect: ExpectStatic,
			expectedWorkflowName?: string
		) {
			const handler = http.put(
				"*/accounts/:accountId/workflows/:workflowName",
				({ params }) => {
					if (expectedWorkflowName) {
						expect(params.workflowName).toBe(expectedWorkflowName);
					}
					return HttpResponse.json(
						createFetchResult({ id: "mock-new-workflow-id" })
					);
				}
			);
			msw.use(handler);
		}

		beforeEach(() => {
			msw.use(
				http.get("*/accounts/:accountId/workflows/:workflowName", () => {
					return HttpResponse.json(
						{
							success: false,
							errors: [{ code: 10200, message: "Workflow not found" }],
							messages: [],
							result: null,
						},
						{ status: 404 }
					);
				})
			);
		});

		it("should deploy a workflow", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			mockDeployWorkflow(expect, "my-workflow");
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedScriptApiDate: null,
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});

			await runWrangler("deploy");

			expect(std.warn).toMatchInlineSnapshot(`""`);
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                        Resource
				env.WORKFLOW (MyWorkflow)      Workflow

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				  workflow: my-workflow
				Current Version ID: Galaxy-Class"
			`);
		});

		it("should deploy Artifacts event triggers after their target Workflows", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
				triggers: {
					events: [
						{
							type: "cf.artifacts.repo.pushed",
							filter: {
								namespace: "my-namespace",
								repo_name: "my-repo",
							},
							targets: [
								{
									type: "workflow",
									workflow_name: "my-workflow",
								},
							],
						},
					],
				},
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			let workflowDeployed = false;
			msw.use(
				http.put("*/accounts/:accountId/workflows/:workflowName", () => {
					workflowDeployed = true;
					return HttpResponse.json(
						createFetchResult({ id: "mock-new-workflow-id" })
					);
				}),
				http.put(
					"*/accounts/:accountId/triggers/:scriptName",
					async ({ params, request }) => {
						expect(workflowDeployed).toBe(true);
						expect(params.scriptName).toBe("test-name");
						expect(await request.json()).toEqual([
							{
								type: "cf.artifacts.repo.pushed",
								filter: {
									namespace: "my-namespace",
									repo_name: "my-repo",
								},
								targets: [
									{
										type: "workflow",
										workflow_name: "my-workflow",
										script_name: "test-name",
									},
								],
							},
						]);
						return HttpResponse.json(createFetchResult({}));
					}
				)
			);
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});

			await runWrangler("deploy");
			expect(std.out).toContain("event triggers: 1");
		});

		it("should clear event triggers with an empty array", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				triggers: { events: [] },
			});
			await fs.promises.writeFile("index.js", "export default {};");
			msw.use(
				http.put(
					"*/accounts/:accountId/triggers/:scriptName",
					async ({ request }) => {
						expect(await request.json()).toEqual([]);
						return HttpResponse.json(createFetchResult({}));
					}
				)
			);
			mockSubDomainRequest();
			mockUploadWorkerRequest({ expectedType: "esm" });

			await runWrangler("deploy");
		});

		it("should reject event targets that are not defined by the Worker", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				triggers: {
					events: [
						{
							type: "cf.artifacts.repo.pushed",
							targets: [
								{
									type: "workflow",
									workflow_name: "missing-workflow",
								},
							],
						},
					],
				},
			});
			await fs.promises.writeFile("index.js", "export default {};");

			await expect(runWrangler("deploy")).rejects.toThrow(
				'Event trigger "cf.artifacts.repo.pushed" targets Workflow "missing-workflow", but that Workflow is not defined by this Worker.\n\nAdd it to the "workflows" configuration or remove the event trigger target.'
			);
		});

		it("should send event triggers of unlisted types to the API unchanged", async ({
			expect,
		}) => {
			const events: EventTrigger[] = [
				{
					type: "example.widget.created",
					filter: { widget_id: "w-1", size: 3, archived: false },
					targets: [{ type: "workflow", workflow_name: "my-workflow" }],
				},
				{
					type: "cf.example.widget.created",
					targets: [{ type: "workflow", workflow_name: "my-workflow" }],
				},
			];
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
				triggers: { events },
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			let requestBody: unknown;
			msw.use(
				http.put("*/accounts/:accountId/workflows/:workflowName", () =>
					HttpResponse.json(createFetchResult({ id: "mock-new-workflow-id" }))
				),
				http.put(
					"*/accounts/:accountId/triggers/:scriptName",
					async ({ request }) => {
						requestBody = await request.text();
						return HttpResponse.json(createFetchResult({}));
					}
				)
			);
			mockSubDomainRequest();
			mockUploadWorkerRequest();

			await runWrangler("deploy");

			expect(requestBody).toBe(
				JSON.stringify(
					events.map((event) => ({
						...event,
						targets: event.targets.map((target) => ({
							...target,
							script_name: "test-name",
						})),
					}))
				)
			);
			expect(std.out).toContain("event triggers: 2");
		});

		it("should report the API's rejection of an event trigger", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
				triggers: {
					events: [
						{
							type: "example.widget.created",
							filter: { widget_id: "w-1" },
							targets: [{ type: "workflow", workflow_name: "my-workflow" }],
						},
					],
				},
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			msw.use(
				http.put("*/accounts/:accountId/workflows/:workflowName", () =>
					HttpResponse.json(createFetchResult({ id: "mock-new-workflow-id" }))
				),
				http.put("*/accounts/:accountId/triggers/:scriptName", () =>
					HttpResponse.json(
						createFetchResult(null, false, [
							{
								code: 10001,
								message: 'Unknown event type "example.widget.created".',
							},
						]),
						{ status: 400 }
					)
				)
			);
			mockSubDomainRequest();
			mockUploadWorkerRequest();

			await expect(runWrangler("deploy")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: Trigger configuration for "test-name" was only partially updated:

				  Event triggers:
				    - Not updated for Worker "test-name": A request to the Cloudflare API (/accounts/some-account-id/triggers/test-name) failed.
				      - Unknown event type "example.widget.created". [code: 10001]

				Successful trigger changes were not rolled back.]
			`);
		});

		it("should reject unlisted event targets that are not defined by the Worker", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				triggers: {
					events: [
						{
							type: "example.widget.created",
							targets: [
								{
									type: "workflow",
									workflow_name: "missing-workflow",
								},
							],
						},
					],
				},
			});
			await fs.promises.writeFile("index.js", "export default {};");

			await expect(runWrangler("deploy")).rejects.toThrow(
				'Event trigger "example.widget.created" targets Workflow "missing-workflow", but that Workflow is not defined by this Worker.'
			);
		});

		it("should prompt to create a workers.dev subdomain before deploying owned Workflows", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				workers_dev: false,
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});
			mockSubDomainRequest("does-not-exist", false);
			mockConfirm({
				text: "Would you like to register a workers.dev subdomain now?",
				result: false,
			});
			msw.use(
				http.put("*/accounts/:accountId/workflows/:workflowName", () => {
					throw new Error(
						"Workflows API should not be called until the account has a workers.dev subdomain."
					);
				})
			);

			await expect(runWrangler("deploy")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: Workflows require your account to have a workers.dev subdomain. Register a workers.dev subdomain here:
				https://dash.cloudflare.com/some-account-id/workers/onboarding]
			`);

			expect(std.warn).toContain(
				"You need to register a workers.dev subdomain before deploying Workflows"
			);
		});

		it("should deploy owned Workflows when granular auth prevents the account subdomain lookup", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				workers_dev: false,
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});
			const deployedWorkflows: string[] = [];
			msw.use(
				http.get("*/accounts/:accountId/workers/subdomain", () =>
					HttpResponse.json(
						createFetchResult(null, false, [
							{ code: 10000, message: "Authentication error" },
						]),
						{ status: 403 }
					)
				),
				http.put(
					"*/accounts/:accountId/workflows/:workflowName",
					({ params }) => {
						deployedWorkflows.push(String(params.workflowName));
						return HttpResponse.json(
							createFetchResult({ id: "mock-new-workflow-id" })
						);
					}
				)
			);

			await runWrangler("deploy");

			expect(deployedWorkflows).toEqual(["my-workflow"]);
			expect(std.out).toContain("workflow: my-workflow");
			expect(std.err).toBe("");
		});

		it("should deploy a workflow with limits", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						limits: { steps: 5000 },
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			const handler = http.put(
				"*/accounts/:accountId/workflows/:workflowName",
				async ({ params, request }) => {
					expect(params.workflowName).toBe("my-workflow");
					const body = (await request.json()) as Record<string, unknown>;
					expect(body).toEqual({
						script_name: "test-name",
						class_name: "MyWorkflow",
						limits: { steps: 5000 },
					});
					return HttpResponse.json(
						createFetchResult({ id: "mock-new-workflow-id" })
					);
				}
			);
			msw.use(handler);
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});

			await runWrangler("deploy");

			expect(std.warn).toMatchInlineSnapshot(`""`);
			expect(std.out).toContain("workflow: my-workflow");
		});

		it("should deploy a workflow with default_retention", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						default_retention: {
							success_retention: "3 days",
							error_retention: 86400000,
						},
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			const handler = http.put(
				"*/accounts/:accountId/workflows/:workflowName",
				async ({ params, request }) => {
					expect(params.workflowName).toBe("my-workflow");
					const body = (await request.json()) as Record<string, unknown>;
					expect(body).toEqual({
						script_name: "test-name",
						class_name: "MyWorkflow",
						default_retention: {
							success_retention: "3 days",
							error_retention: 86400000,
						},
					});
					return HttpResponse.json(
						createFetchResult({ id: "mock-new-workflow-id" })
					);
				}
			);
			msw.use(handler);
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});

			await runWrangler("deploy");

			expect(std.warn).toMatchInlineSnapshot(`""`);
			expect(std.out).toContain("workflow: my-workflow");
		});

		it("should deploy a workflow with a jurisdiction", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						jurisdiction: "eu",
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			const handler = http.put(
				"*/accounts/:accountId/workflows/:workflowName",
				async ({ params, request }) => {
					expect(params.workflowName).toBe("my-workflow");
					expect(await request.json()).toEqual({
						script_name: "test-name",
						class_name: "MyWorkflow",
						jurisdiction: "eu",
					});
					return HttpResponse.json(
						createFetchResult({ id: "mock-new-workflow-id" })
					);
				}
			);
			msw.use(handler);
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});

			await runWrangler("deploy");

			expect(std.warn).toMatchInlineSnapshot(`""`);
			expect(std.out).toContain("workflow: my-workflow");
		});

		it("should deploy a workflow with concurrency", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						concurrency: { limit: 10 },
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			const handler = http.put(
				"*/accounts/:accountId/workflows/:workflowName",
				async ({ params, request }) => {
					expect(params.workflowName).toBe("my-workflow");
					const body = (await request.json()) as Record<string, unknown>;
					expect(body).toEqual({
						script_name: "test-name",
						class_name: "MyWorkflow",
						concurrency: { limit: 10 },
					});
					return HttpResponse.json(
						createFetchResult({ id: "mock-new-workflow-id" })
					);
				}
			);
			msw.use(handler);
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});

			await runWrangler("deploy");

			expect(std.warn).toMatchInlineSnapshot(`""`);
			expect(std.out).toContain("workflow: my-workflow");
		});

		it("should deploy a workflow with schedules", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						schedules: "0 * * * *",
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			const handler = http.put(
				"*/accounts/:accountId/workflows/:workflowName",
				async ({ params, request }) => {
					expect(params.workflowName).toBe("my-workflow");
					const body = (await request.json()) as Record<string, unknown>;
					expect(body).toEqual({
						script_name: "test-name",
						class_name: "MyWorkflow",
						schedules: [{ cron: "0 * * * *" }],
					});
					return HttpResponse.json(
						createFetchResult({ id: "mock-new-workflow-id" })
					);
				}
			);
			msw.use(handler);
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});

			await runWrangler("deploy");

			expect(std.warn).toMatchInlineSnapshot(`""`);
			expect(std.out).toContain("workflow: my-workflow");
		});

		it("should explain that cron-triggered workflows require a paid plan", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						schedules: "0 * * * *",
					},
				],
				triggers: {
					events: [
						{
							type: "cf.artifacts.repo.pushed",
							targets: [
								{
									type: "workflow",
									workflow_name: "my-workflow",
								},
							],
						},
					],
				},
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			msw.use(
				http.put("*/accounts/:accountId/workflows/:workflowName", () => {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{
								code: WORKFLOW_CRON_REQUIRES_PAID_PLAN_CODE,
								message: "Cron-triggered workflows require a paid plan",
							},
						]),
						{ status: 403 }
					);
				}),
				http.put("*/accounts/:accountId/triggers/:scriptName", () => {
					throw new Error(
						"Event triggers should not be replaced after a Workflow deployment fails."
					);
				})
			);
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});

			await expect(runWrangler("deploy")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: Trigger configuration for "test-name" was only partially updated:

				  Workflows:
				    - Workflow "my-workflow" has "schedules" configured, but scheduled Workflows require a paid Workers plan.

				  Event triggers:
				    - Not updated because Workflow "my-workflow" failed to deploy.

				Successful trigger changes were not rolled back.]
			`);
		});

		it("should explain that a workflow's jurisdiction cannot be changed", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						jurisdiction: "us",
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			msw.use(
				http.put("*/accounts/:accountId/workflows/:workflowName", () => {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{
								code: WORKFLOW_JURISDICTION_IMMUTABLE_CODE,
								message: "workflows.api.error.workflow.jurisdiction_immutable",
							},
						]),
						{ status: 409 }
					);
				})
			);
			mockSubDomainRequest();
			mockUploadWorkerRequest();

			await expect(runWrangler("deploy")).rejects.toThrow(
				`Workflow "my-workflow" already exists with a different jurisdiction, and a Workflow's jurisdiction cannot be changed after it is created. Give the Workflow a new name, or delete the existing Workflow first, which also deletes its instances.`
			);
		});

		it("should update event triggers when an unrelated Workflow fails", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "TARGET_WORKFLOW",
						name: "target-workflow",
						class_name: "TargetWorkflow",
					},
					{
						binding: "UNRELATED_WORKFLOW",
						name: "unrelated-workflow",
						class_name: "UnrelatedWorkflow",
					},
				],
				triggers: {
					events: [
						{
							type: "cf.artifacts.repo.pushed",
							targets: [
								{
									type: "workflow",
									workflow_name: "target-workflow",
								},
							],
						},
					],
				},
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class TargetWorkflow extends WorkflowEntrypoint {};
                export class UnrelatedWorkflow extends WorkflowEntrypoint {};
            `
			);

			let eventTriggersUpdated = false;
			msw.use(
				http.put(
					"*/accounts/:accountId/workflows/:workflowName",
					({ params }) => {
						if (params.workflowName === "unrelated-workflow") {
							return HttpResponse.json(
								createFetchResult(null, false, [
									{
										code: 10000,
										message: "Unrelated Workflow failed",
									},
								]),
								{ status: 500 }
							);
						}

						return HttpResponse.json(
							createFetchResult({ id: "mock-new-workflow-id" })
						);
					}
				),
				http.put("*/accounts/:accountId/triggers/:scriptName", () => {
					eventTriggersUpdated = true;
					return HttpResponse.json(createFetchResult({}));
				})
			);
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "TARGET_WORKFLOW",
						workflow_name: "target-workflow",
						class_name: "TargetWorkflow",
					},
					{
						type: "workflow",
						name: "UNRELATED_WORKFLOW",
						workflow_name: "unrelated-workflow",
						class_name: "UnrelatedWorkflow",
					},
				],
			});

			await expect(runWrangler("deploy")).rejects.toThrow(
				'Trigger configuration for "test-name" was only partially updated'
			);
			expect(eventTriggersUpdated).toBe(true);
		});

		it("should deploy a workflow with schedules as an array of cron expressions", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						schedules: ["0 * * * *", "0 9 * * 1"],
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			const handler = http.put(
				"*/accounts/:accountId/workflows/:workflowName",
				async ({ params, request }) => {
					expect(params.workflowName).toBe("my-workflow");
					const body = (await request.json()) as Record<string, unknown>;
					expect(body).toEqual({
						script_name: "test-name",
						class_name: "MyWorkflow",
						schedules: [{ cron: "0 * * * *" }, { cron: "0 9 * * 1" }],
					});
					return HttpResponse.json(
						createFetchResult({ id: "mock-new-workflow-id" })
					);
				}
			);
			msw.use(handler);
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});

			await runWrangler("deploy");

			expect(std.warn).toMatchInlineSnapshot(`""`);
			expect(std.out).toContain("workflow: my-workflow");
		});

		it("should deploy a workflow with both limits and schedules", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						limits: { steps: 5000 },
						schedules: "*/15 * * * *",
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			const handler = http.put(
				"*/accounts/:accountId/workflows/:workflowName",
				async ({ params, request }) => {
					expect(params.workflowName).toBe("my-workflow");
					const body = (await request.json()) as Record<string, unknown>;
					expect(body).toEqual({
						script_name: "test-name",
						class_name: "MyWorkflow",
						limits: { steps: 5000 },
						schedules: [{ cron: "*/15 * * * *" }],
					});
					return HttpResponse.json(
						createFetchResult({ id: "mock-new-workflow-id" })
					);
				}
			);
			msw.use(handler);
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});

			await runWrangler("deploy");

			expect(std.warn).toMatchInlineSnapshot(`""`);
			expect(std.out).toContain("workflow: my-workflow");
		});

		it("should not call Workflow's API if the workflow binds to another script", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				name: "this-script",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "another-script",
					},
				],
			});

			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedScriptName: "this-script",
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "another-script",
					},
				],
			});

			const handler = http.put(
				"*/accounts/:accountId/workflows/:workflowName",
				() => {
					expect(
						false,
						"Workflows API should not be called at all, in this case."
					);
				}
			);
			msw.use(handler);
			await fs.promises.writeFile(
				"index.js",
				`
                export default {};
            `
			);

			await runWrangler("deploy");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                                                    Resource
				env.WORKFLOW (MyWorkflow (defined in another-script))      Workflow

				Uploaded this-script (TIMINGS)
				Deployed this-script triggers (TIMINGS)
				  https://this-script.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
		});

		it.for([
			{ declared: "a declared", workflowType: "example" },
			{ declared: "no", workflowType: undefined },
		])(
			"should send $declared Workflow type to the Workflows API",
			async ({ workflowType }, { expect }) => {
				writeWranglerConfig({
					main: "index.js",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "my-workflow",
							class_name: "MyWorkflow",
							...(workflowType === undefined ? {} : { type: workflowType }),
						},
					],
				});
				await fs.promises.writeFile(
					"index.js",
					`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
				);

				let requestBody: unknown;
				msw.use(
					http.put(
						"*/accounts/:accountId/workflows/:workflowName",
						async ({ request }) => {
							requestBody = await request.json();
							return HttpResponse.json(
								createFetchResult({ id: "mock-new-workflow-id" })
							);
						}
					)
				);
				mockSubDomainRequest();
				mockUploadWorkerRequest({
					expectedBindings: [
						{
							type: "workflow",
							name: "WORKFLOW",
							workflow_name: "my-workflow",
							class_name: "MyWorkflow",
						},
					],
				});

				await runWrangler("deploy");

				expect(requestBody).toStrictEqual({
					script_name: "test-name",
					class_name: "MyWorkflow",
					...(workflowType === undefined ? {} : { type: workflowType }),
				});
			}
		);

		it("should report the API's refusal of a Workflow type", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						type: "example",
					},
				],
				triggers: {
					events: [
						{
							type: "cf.artifacts.repo.pushed",
							targets: [{ type: "workflow", workflow_name: "my-workflow" }],
						},
					],
				},
			});
			await fs.promises.writeFile(
				"index.js",
				`
                import { WorkflowEntrypoint } from 'cloudflare:workers';
                export default {};
                export class MyWorkflow extends WorkflowEntrypoint {};
            `
			);

			msw.use(
				http.put("*/accounts/:accountId/workflows/:workflowName", () =>
					HttpResponse.json(
						createFetchResult(null, false, [
							{
								code: 10001,
								message: 'Unsupported Workflow type "example".',
							},
						]),
						{ status: 400 }
					)
				),
				http.put("*/accounts/:accountId/triggers/:scriptName", () => {
					throw new Error(
						"Event triggers should not be replaced after a Workflow deployment fails."
					);
				})
			);
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			});

			await expect(runWrangler("deploy")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: Trigger configuration for "test-name" was only partially updated:

				  Workflows:
				    - Workflow "my-workflow": A request to the Cloudflare API (/accounts/some-account-id/workflows/my-workflow) failed.
				      - Unsupported Workflow type "example". [code: 10001]

				  Event triggers:
				    - Not updated because Workflow "my-workflow" failed to deploy.

				Successful trigger changes were not rolled back.]
			`);
		});

		it.for([
			{ key: "limits", value: { steps: 5000 } },
			{ key: "concurrency", value: { limit: 10 } },
			{ key: "schedules", value: "0 * * * *" },
			{ key: "default_retention", value: { success_retention: "3 days" } },
			{ key: "jurisdiction", value: "eu" },
			{ key: "type", value: "example" },
		])(
			"should refuse $key on a binding to another Worker's Workflow before uploading",
			async ({ key, value }, { expect }) => {
				writeWranglerConfig({
					main: "index.js",
					name: "this-script",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "my-workflow",
							class_name: "MyWorkflow",
							script_name: "another-script",
							[key]: value,
						},
					],
				});
				await fs.promises.writeFile("index.js", "export default {};");

				const scriptRequests: string[] = [];
				msw.use(
					http.all("*/accounts/:accountId/workers/scripts/*", ({ request }) => {
						scriptRequests.push(`${request.method} ${request.url}`);
						return HttpResponse.json(createFetchResult(null, false), {
							status: 500,
						});
					})
				);

				await expect(runWrangler("deploy")).rejects.toThrow(
					`Workflow "my-workflow" has "${key}" configured but references external script "another-script". Configure ${key} on the worker that defines the workflow.`
				);
				expect(scriptRequests).toEqual([]);
			}
		);

		it("should error when deploying a workflow with limits that references an external script", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				name: "this-script",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "another-script",
						limits: { steps: 5000 },
					},
				],
			});

			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedScriptName: "this-script",
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "another-script",
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                export default {};
            `
			);

			await expect(runWrangler("deploy")).rejects.toThrow(
				'Workflow "my-workflow" has "limits" configured but references external script "another-script"'
			);
		});

		it("should error when deploying a workflow with concurrency that references an external script", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				name: "this-script",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "another-script",
						concurrency: { limit: 10 },
					},
				],
			});

			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedScriptName: "this-script",
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "another-script",
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                export default {};
            `
			);

			await expect(runWrangler("deploy")).rejects.toThrow(
				'Workflow "my-workflow" has "concurrency" configured but references external script "another-script"'
			);
		});

		it("should error when deploying a workflow with schedules that references an external script", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				name: "this-script",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "another-script",
						schedules: "0 * * * *",
					},
				],
			});

			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedScriptName: "this-script",
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "another-script",
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                export default {};
            `
			);

			await expect(runWrangler("deploy")).rejects.toThrow(
				'Workflow "my-workflow" has "schedules" configured but references external script "another-script"'
			);
		});

		it("should error when deploying a workflow with default_retention that references an external script", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				name: "this-script",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "another-script",
						default_retention: { success_retention: "3 days" },
					},
				],
			});

			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedScriptName: "this-script",
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "another-script",
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                export default {};
            `
			);

			await expect(runWrangler("deploy")).rejects.toThrow(
				'Workflow "my-workflow" has "default_retention" configured but references external script "another-script"'
			);
		});

		it("should error when deploying a workflow with a jurisdiction that references an external script", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				name: "this-script",
				workflows: [
					{
						binding: "WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "another-script",
						jurisdiction: "eu",
					},
				],
			});

			mockSubDomainRequest();
			mockUploadWorkerRequest({
				expectedScriptName: "this-script",
				expectedBindings: [
					{
						type: "workflow",
						name: "WORKFLOW",
						workflow_name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "another-script",
					},
				],
			});
			await fs.promises.writeFile(
				"index.js",
				`
                export default {};
            `
			);

			await expect(runWrangler("deploy")).rejects.toThrow(
				'Workflow "my-workflow" has "jurisdiction" configured but references external script "another-script"'
			);
		});

		describe("workflow exports", () => {
			const workflowSource = `
				import { WorkflowEntrypoint } from 'cloudflare:workers';
				export default {};
				export class MyWorkflow extends WorkflowEntrypoint {};
			`;

			it("should upload workflow exports and provision them", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					exports: {
						MyWorkflow: {
							type: "workflow",
							name: "my-workflow",
							limits: { steps: 10 },
						},
					},
				});
				await fs.promises.writeFile("index.js", workflowSource);

				const putBodies: unknown[] = [];
				msw.use(
					http.put(
						"*/accounts/:accountId/workflows/:workflowName",
						async ({ params, request }) => {
							expect(params.workflowName).toBe("my-workflow");
							putBodies.push(await request.json());
							return HttpResponse.json(
								createFetchResult({ id: "mock-new-workflow-id" })
							);
						}
					)
				);
				mockSubDomainRequest();
				mockUploadWorkerRequest({
					expectedExports: {
						MyWorkflow: {
							type: "workflow",
							name: "my-workflow",
							limits: { steps: 10 },
						},
					},
					expectedScriptApiDate: "2026-11-09",
				});

				await runWrangler("deploy");

				expect(putBodies).toEqual([
					{
						script_name: "test-name",
						class_name: "MyWorkflow",
						limits: { steps: 10 },
					},
				]);
				expect(std.out).toContain("workflow: my-workflow");
			});

			it("should provision every setting declared on a workflow export", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					exports: {
						MyWorkflow: {
							type: "workflow",
							name: "my-workflow",
							limits: { steps: 10 },
							concurrency: { limit: 5 },
							schedules: ["0 * * * *", "30 * * * *"],
							default_retention: {
								success_retention: "3 days",
								error_retention: 86_400_000,
							},
							jurisdiction: "fedramp",
						},
					},
				});
				await fs.promises.writeFile("index.js", workflowSource);

				const putBodies: unknown[] = [];
				msw.use(
					http.put(
						"*/accounts/:accountId/workflows/:workflowName",
						async ({ request }) => {
							putBodies.push(await request.json());
							return HttpResponse.json(
								createFetchResult({ id: "mock-new-workflow-id" })
							);
						}
					)
				);
				mockSubDomainRequest();
				mockUploadWorkerRequest({
					expectedExports: {
						MyWorkflow: {
							type: "workflow",
							name: "my-workflow",
							limits: { steps: 10 },
							concurrency: { limit: 5 },
							schedules: ["0 * * * *", "30 * * * *"],
							default_retention: {
								success_retention: "3 days",
								error_retention: 86_400_000,
							},
							jurisdiction: "fedramp",
						},
					},
				});

				await runWrangler("deploy");

				expect(putBodies).toEqual([
					{
						script_name: "test-name",
						class_name: "MyWorkflow",
						limits: { steps: 10 },
						concurrency: { limit: 5 },
						schedules: [{ cron: "0 * * * *" }, { cron: "30 * * * *" }],
						default_retention: {
							success_retention: "3 days",
							error_retention: 86_400_000,
						},
						jurisdiction: "fedramp",
					},
				]);
			});

			it("should provision a workflow declared by both a binding and an export once", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "my-workflow",
							class_name: "MyWorkflow",
						},
					],
					exports: {
						MyWorkflow: {
							type: "workflow",
							name: "my-workflow",
							limits: { steps: 10 },
						},
					},
				});
				await fs.promises.writeFile("index.js", workflowSource);

				const putBodies: unknown[] = [];
				msw.use(
					http.put(
						"*/accounts/:accountId/workflows/:workflowName",
						async ({ request }) => {
							putBodies.push(await request.json());
							return HttpResponse.json(
								createFetchResult({ id: "mock-new-workflow-id" })
							);
						}
					)
				);
				mockSubDomainRequest();
				mockUploadWorkerRequest({
					expectedBindings: [
						{
							type: "workflow",
							name: "WORKFLOW",
							workflow_name: "my-workflow",
							class_name: "MyWorkflow",
						},
					],
					expectedExports: {
						MyWorkflow: {
							type: "workflow",
							name: "my-workflow",
							limits: { steps: 10 },
						},
					},
				});

				await runWrangler("deploy");

				expect(putBodies).toEqual([
					{
						script_name: "test-name",
						class_name: "MyWorkflow",
						limits: { steps: 10 },
					},
				]);
			});

			it("should explain a paid-plan error for scheduled workflow exports returned by the deploy", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					exports: {
						MyWorkflow: {
							type: "workflow",
							name: "my-workflow",
							schedules: "0 * * * *",
						},
					},
				});
				await fs.promises.writeFile("index.js", workflowSource);

				mockUploadWorkerRequest();
				msw.use(
					http.post(
						"*/accounts/:accountId/workers/scripts/:scriptName/deployments",
						() =>
							HttpResponse.json(
								createFetchResult(null, false, [
									{
										code: WORKFLOW_CRON_REQUIRES_PAID_PLAN_CODE,
										message: "workflow.cron_requires_paid_plan",
									},
								]),
								{ status: 403 }
							)
					)
				);

				await expect(runWrangler("deploy")).rejects.toThrow(
					'A Workflow has "schedules" configured, but scheduled Workflows require a paid Workers plan.'
				);
			});

			it("should check a binding against an export using the name passed to --name", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					name: "original-name",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "my-workflow",
							class_name: "OldWorkflow",
							script_name: "deployed-name",
						},
					],
					exports: {
						MyWorkflow: { type: "workflow", name: "my-workflow" },
					},
				});
				await fs.promises.writeFile("index.js", workflowSource);

				await expect(
					runWrangler("deploy --name deployed-name")
				).rejects.toThrow(
					'"workflows[0]" and "exports.MyWorkflow" both declare the Workflow "my-workflow", but with different classes ("OldWorkflow" and "MyWorkflow").'
				);
			});

			it("should allow event triggers to target workflow exports", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					exports: {
						MyWorkflow: { type: "workflow", name: "my-workflow" },
					},
					triggers: {
						events: [
							{
								type: "cf.artifacts.repo.pushed",
								targets: [{ type: "workflow", workflow_name: "my-workflow" }],
							},
						],
					},
				});
				await fs.promises.writeFile("index.js", workflowSource);

				msw.use(
					http.put("*/accounts/:accountId/workflows/:workflowName", () =>
						HttpResponse.json(createFetchResult({ id: "mock-new-workflow-id" }))
					),
					http.put("*/accounts/:accountId/triggers/:scriptName", () =>
						HttpResponse.json(createFetchResult({}))
					)
				);
				mockSubDomainRequest();
				mockUploadWorkerRequest();

				await runWrangler("deploy");

				expect(std.out).toContain("event triggers: 1");
			});
		});

		describe("workflow script_name validation with environments", () => {
			it("should error when script_name matches top-level name but not env-suffixed name and limits are set", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					name: "my-app",
					env: {
						staging: {
							workflows: [
								{
									binding: "WORKFLOW",
									name: "my-workflow",
									class_name: "MyWorkflow",
									script_name: "my-app",
									limits: { steps: 5000 },
								},
							],
						},
					},
				});
				await fs.promises.writeFile("index.js", `export default {};`);

				mockSubDomainRequest();
				mockUploadWorkerRequest({
					expectedScriptName: "my-app-staging",
				});

				await expect(runWrangler("deploy --env staging")).rejects.toThrow(
					'Workflow "my-workflow" has "limits" configured but references external script "my-app"'
				);
			});

			it("should allow limits when script_name matches the env-suffixed name", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					name: "my-app",
					env: {
						staging: {
							workflows: [
								{
									binding: "WORKFLOW",
									name: "my-workflow",
									class_name: "MyWorkflow",
									script_name: "my-app-staging",
									limits: { steps: 5000 },
								},
							],
						},
					},
				});
				await fs.promises.writeFile(
					"index.js",
					`
					import { WorkflowEntrypoint } from 'cloudflare:workers';
					export default {};
					export class MyWorkflow extends WorkflowEntrypoint {};
				`
				);

				const handler = http.put(
					"*/accounts/:accountId/workflows/:workflowName",
					async ({ params, request }) => {
						expect(params.workflowName).toBe("my-workflow");
						const body = (await request.json()) as Record<string, unknown>;
						expect(body).toEqual({
							script_name: "my-app-staging",
							class_name: "MyWorkflow",
							limits: { steps: 5000 },
						});
						return HttpResponse.json(
							createFetchResult({ id: "mock-new-workflow-id" })
						);
					}
				);
				msw.use(handler);
				mockSubDomainRequest();
				mockUploadWorkerRequest({
					expectedScriptName: "my-app-staging",
				});

				await runWrangler("deploy --env staging");

				expect(std.warn).toMatchInlineSnapshot(`""`);
				expect(std.out).toContain("workflow: my-workflow");
			});

			it("should deploy external script_name under env without limits", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					name: "my-app",
					env: {
						staging: {
							workflows: [
								{
									binding: "WORKFLOW",
									name: "my-workflow",
									class_name: "MyWorkflow",
									script_name: "another-script",
								},
							],
						},
					},
				});
				await fs.promises.writeFile("index.js", `export default {};`);

				const handler = http.put(
					"*/accounts/:accountId/workflows/:workflowName",
					() => {
						expect(
							false,
							"Workflows API should not be called for external bindings."
						);
					}
				);
				msw.use(handler);
				mockSubDomainRequest();
				mockUploadWorkerRequest({
					expectedScriptName: "my-app-staging",
					expectedBindings: [
						{
							type: "workflow",
							name: "WORKFLOW",
							workflow_name: "my-workflow",
							class_name: "MyWorkflow",
							script_name: "another-script",
						},
					],
				});

				await runWrangler("deploy --env staging");

				expect(std.out).toContain("Uploaded my-app-staging");
			});

			it("should error when script_name matches top-level name but not env-suffixed name and schedules is set", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					name: "my-app",
					env: {
						staging: {
							workflows: [
								{
									binding: "WORKFLOW",
									name: "my-workflow",
									class_name: "MyWorkflow",
									script_name: "my-app",
									schedules: "0 * * * *",
								},
							],
						},
					},
				});
				await fs.promises.writeFile("index.js", `export default {};`);

				mockSubDomainRequest();
				mockUploadWorkerRequest({
					expectedScriptName: "my-app-staging",
				});

				await expect(runWrangler("deploy --env staging")).rejects.toThrow(
					'Workflow "my-workflow" has "schedules" configured but references external script "my-app"'
				);
			});

			it("should allow schedules when script_name matches the env-suffixed name", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					name: "my-app",
					env: {
						staging: {
							workflows: [
								{
									binding: "WORKFLOW",
									name: "my-workflow",
									class_name: "MyWorkflow",
									script_name: "my-app-staging",
									schedules: "0 * * * *",
								},
							],
						},
					},
				});
				await fs.promises.writeFile(
					"index.js",
					`
					import { WorkflowEntrypoint } from 'cloudflare:workers';
					export default {};
					export class MyWorkflow extends WorkflowEntrypoint {};
				`
				);

				const handler = http.put(
					"*/accounts/:accountId/workflows/:workflowName",
					async ({ params, request }) => {
						expect(params.workflowName).toBe("my-workflow");
						const body = (await request.json()) as Record<string, unknown>;
						expect(body).toEqual({
							script_name: "my-app-staging",
							class_name: "MyWorkflow",
							schedules: [{ cron: "0 * * * *" }],
						});
						return HttpResponse.json(
							createFetchResult({ id: "mock-new-workflow-id" })
						);
					}
				);
				msw.use(handler);
				mockSubDomainRequest();
				mockUploadWorkerRequest({
					expectedScriptName: "my-app-staging",
				});

				await runWrangler("deploy --env staging");

				expect(std.warn).toMatchInlineSnapshot(`""`);
				expect(std.out).toContain("workflow: my-workflow");
			});

			it("should deploy external script_name under env without schedules", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					name: "my-app",
					env: {
						staging: {
							workflows: [
								{
									binding: "WORKFLOW",
									name: "my-workflow",
									class_name: "MyWorkflow",
									script_name: "another-script",
								},
							],
						},
					},
				});
				await fs.promises.writeFile("index.js", `export default {};`);

				const handler = http.put(
					"*/accounts/:accountId/workflows/:workflowName",
					() => {
						expect(
							false,
							"Workflows API should not be called for external bindings."
						);
					}
				);
				msw.use(handler);
				mockSubDomainRequest();
				mockUploadWorkerRequest({
					expectedScriptName: "my-app-staging",
					expectedBindings: [
						{
							type: "workflow",
							name: "WORKFLOW",
							workflow_name: "my-workflow",
							class_name: "MyWorkflow",
							script_name: "another-script",
						},
					],
				});

				await runWrangler("deploy --env staging");

				expect(std.out).toContain("Uploaded my-app-staging");
			});
		});

		describe("workflow conflict detection", () => {
			function mockGetWorkflow(
				workflowsByName: Record<
					string,
					{
						id: string;
						name: string;
						script_name: string;
						class_name: string;
						created_on: string;
						modified_on: string;
						jurisdiction?: string;
					} | null
				>
			) {
				msw.use(
					http.get(
						"*/accounts/:accountId/workflows/:workflowName",
						({ params }) => {
							const workflow = workflowsByName[params.workflowName as string];
							if (workflow === null || workflow === undefined) {
								return HttpResponse.json(
									{
										success: false,
										errors: [
											{ code: WORKFLOW_NOT_FOUND_CODE, message: "Not found" },
										],
										messages: [],
										result: null,
									},
									{ status: 404 }
								);
							}
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: workflow,
							});
						}
					)
				);
			}

			it("should warn when deploying a workflow that belongs to a different worker", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "my-workflow",
							class_name: "MyWorkflow",
						},
					],
				});
				await fs.promises.writeFile(
					"index.js",
					`
					import { WorkflowEntrypoint } from 'cloudflare:workers';
					export default {};
					export class MyWorkflow extends WorkflowEntrypoint {};
				`
				);

				mockGetWorkflow({
					"my-workflow": {
						id: "existing-workflow-id",
						name: "my-workflow",
						script_name: "other-worker",
						class_name: "SomeClass",
						created_on: "2024-01-01T00:00:00Z",
						modified_on: "2024-01-01T00:00:00Z",
					},
				});

				mockSubDomainRequest();
				mockUploadWorkerRequest();
				mockDeployWorkflow(expect, "my-workflow");

				mockConfirm({
					text: "Do you want to continue?",
					result: true,
				});

				await runWrangler("deploy");

				expect(std.warn).toContain(
					"already exist and belong to different workers"
				);
				expect(std.warn).toContain(
					'"my-workflow" (currently belongs to "other-worker")'
				);
				expect(std.warn).toContain(
					'Deploying will reassign these workflows to "test-name".'
				);
				expect(std.warn).toContain(
					"Workflow names must be unique per account."
				);
				expect(std.warn).toContain(
					"If this reassignment is unintended, rename the workflow(s) in your wrangler.toml."
				);
			});

			it("should warn when deploying a workflow export that belongs to a different worker", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					exports: {
						MyWorkflow: { type: "workflow", name: "my-workflow" },
					},
				});
				await fs.promises.writeFile(
					"index.js",
					`
					import { WorkflowEntrypoint } from 'cloudflare:workers';
					export default {};
					export class MyWorkflow extends WorkflowEntrypoint {};
				`
				);

				mockGetWorkflow({
					"my-workflow": {
						id: "existing-workflow-id",
						name: "my-workflow",
						script_name: "other-worker",
						class_name: "SomeClass",
						created_on: "2024-01-01T00:00:00Z",
						modified_on: "2024-01-01T00:00:00Z",
					},
				});

				mockSubDomainRequest();
				mockUploadWorkerRequest();
				mockDeployWorkflow(expect, "my-workflow");

				mockConfirm({
					text: "Do you want to continue?",
					result: true,
				});

				await runWrangler("deploy");

				expect(std.warn).toContain(
					'"my-workflow" (currently belongs to "other-worker")'
				);
			});

			it("should abort deploy when user declines the workflow conflict confirmation", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "my-workflow",
							class_name: "MyWorkflow",
						},
					],
				});
				await fs.promises.writeFile(
					"index.js",
					`
					import { WorkflowEntrypoint } from 'cloudflare:workers';
					export default {};
					export class MyWorkflow extends WorkflowEntrypoint {};
				`
				);

				mockGetWorkflow({
					"my-workflow": {
						id: "existing-workflow-id",
						name: "my-workflow",
						script_name: "other-worker",
						class_name: "SomeClass",
						created_on: "2024-01-01T00:00:00Z",
						modified_on: "2024-01-01T00:00:00Z",
					},
				});

				mockConfirm({
					text: "Do you want to continue?",
					result: false,
				});

				await runWrangler("deploy");

				expect(std.warn).toContain(
					"already exist and belong to different workers"
				);
				expect(std.out).not.toContain("Uploaded");
			});

			it("should not warn when workflow belongs to the same worker", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "my-workflow",
							class_name: "MyWorkflow",
						},
					],
				});
				await fs.promises.writeFile(
					"index.js",
					`
					import { WorkflowEntrypoint } from 'cloudflare:workers';
					export default {};
					export class MyWorkflow extends WorkflowEntrypoint {};
				`
				);

				mockGetWorkflow({
					"my-workflow": {
						id: "existing-workflow-id",
						name: "my-workflow",
						script_name: "test-name",
						class_name: "MyWorkflow",
						created_on: "2024-01-01T00:00:00Z",
						modified_on: "2024-01-01T00:00:00Z",
					},
				});

				mockSubDomainRequest();
				mockUploadWorkerRequest();
				mockDeployWorkflow(expect, "my-workflow");

				await runWrangler("deploy");

				expect(std.warn).not.toContain(
					"already exist and belong to different workers"
				);
				expect(std.out).toContain("Uploaded test-name");
			});

			it("should not warn when workflow does not exist yet", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "my-workflow",
							class_name: "MyWorkflow",
						},
					],
				});
				await fs.promises.writeFile(
					"index.js",
					`
					import { WorkflowEntrypoint } from 'cloudflare:workers';
					export default {};
					export class MyWorkflow extends WorkflowEntrypoint {};
				`
				);

				mockGetWorkflow({
					"my-workflow": null,
				});

				mockSubDomainRequest();
				mockUploadWorkerRequest();
				mockDeployWorkflow(expect, "my-workflow");

				await runWrangler("deploy");

				expect(std.warn).not.toContain(
					"already exist and belong to different workers"
				);
				expect(std.out).toContain("Uploaded test-name");
			});

			it("should error before uploading when a workflow's jurisdiction would change", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					workflows: [
						{
							binding: "EU_WORKFLOW",
							name: "eu-workflow",
							class_name: "EuWorkflow",
							jurisdiction: "us",
						},
						{
							binding: "GLOBAL_WORKFLOW",
							name: "global-workflow",
							class_name: "GlobalWorkflow",
							jurisdiction: "eu",
						},
					],
				});
				await fs.promises.writeFile(
					"index.js",
					`
					import { WorkflowEntrypoint } from 'cloudflare:workers';
					export default {};
					export class EuWorkflow extends WorkflowEntrypoint {};
					export class GlobalWorkflow extends WorkflowEntrypoint {};
				`
				);

				mockGetWorkflow({
					"eu-workflow": {
						id: "existing-workflow-1",
						name: "eu-workflow",
						script_name: "test-name",
						class_name: "EuWorkflow",
						created_on: "2024-01-01T00:00:00Z",
						modified_on: "2024-01-01T00:00:00Z",
						jurisdiction: "eu",
					},
					"global-workflow": {
						id: "existing-workflow-2",
						name: "global-workflow",
						script_name: "test-name",
						class_name: "GlobalWorkflow",
						created_on: "2024-01-01T00:00:00Z",
						modified_on: "2024-01-01T00:00:00Z",
					},
				});

				await expect(runWrangler("deploy")).rejects
					.toThrowErrorMatchingInlineSnapshot(`
					[Error: The following Workflow(s) already exist with a different jurisdiction:
					  - "eu-workflow" (has jurisdiction "eu", configured "us")
					  - "global-workflow" (has no jurisdiction, configured "eu")

					A Workflow's jurisdiction is set when it is created and cannot be changed. To use a different jurisdiction, rename the Workflow(s) in your wrangler.toml, or delete the existing Workflow(s) first, which also deletes their instances.]
				`);
				expect(std.out).not.toContain("Uploaded");
			});

			it("should deploy when the configured jurisdiction matches or is left out", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					workflows: [
						{
							binding: "MATCHING_WORKFLOW",
							name: "matching-workflow",
							class_name: "MatchingWorkflow",
							jurisdiction: "eu",
						},
						{
							binding: "UNSET_WORKFLOW",
							name: "unset-workflow",
							class_name: "UnsetWorkflow",
						},
					],
				});
				await fs.promises.writeFile(
					"index.js",
					`
					import { WorkflowEntrypoint } from 'cloudflare:workers';
					export default {};
					export class MatchingWorkflow extends WorkflowEntrypoint {};
					export class UnsetWorkflow extends WorkflowEntrypoint {};
				`
				);

				mockGetWorkflow({
					"matching-workflow": {
						id: "existing-workflow-1",
						name: "matching-workflow",
						script_name: "test-name",
						class_name: "MatchingWorkflow",
						created_on: "2024-01-01T00:00:00Z",
						modified_on: "2024-01-01T00:00:00Z",
						jurisdiction: "eu",
					},
					"unset-workflow": {
						id: "existing-workflow-2",
						name: "unset-workflow",
						script_name: "test-name",
						class_name: "UnsetWorkflow",
						created_on: "2024-01-01T00:00:00Z",
						modified_on: "2024-01-01T00:00:00Z",
						jurisdiction: "eu",
					},
				});

				const putBodies: Record<string, unknown> = {};
				msw.use(
					http.put(
						"*/accounts/:accountId/workflows/:workflowName",
						async ({ params, request }) => {
							putBodies[params.workflowName as string] = await request.json();
							return HttpResponse.json(
								createFetchResult({ id: "mock-new-workflow-id" })
							);
						}
					)
				);
				mockSubDomainRequest();
				mockUploadWorkerRequest();

				await runWrangler("deploy");

				expect(putBodies).toEqual({
					"matching-workflow": {
						script_name: "test-name",
						class_name: "MatchingWorkflow",
						jurisdiction: "eu",
					},
					"unset-workflow": {
						script_name: "test-name",
						class_name: "UnsetWorkflow",
					},
				});
			});

			it("should warn about multiple conflicting workflows", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.js",
					workflows: [
						{
							binding: "WORKFLOW1",
							name: "workflow-one",
							class_name: "WorkflowOne",
						},
						{
							binding: "WORKFLOW2",
							name: "workflow-two",
							class_name: "WorkflowTwo",
						},
					],
				});
				await fs.promises.writeFile(
					"index.js",
					`
					import { WorkflowEntrypoint } from 'cloudflare:workers';
					export default {};
					export class WorkflowOne extends WorkflowEntrypoint {};
					export class WorkflowTwo extends WorkflowEntrypoint {};
				`
				);

				mockGetWorkflow({
					"workflow-one": {
						id: "existing-workflow-1",
						name: "workflow-one",
						script_name: "other-worker-a",
						class_name: "SomeClass",
						created_on: "2024-01-01T00:00:00Z",
						modified_on: "2024-01-01T00:00:00Z",
					},
					"workflow-two": {
						id: "existing-workflow-2",
						name: "workflow-two",
						script_name: "other-worker-b",
						class_name: "AnotherClass",
						created_on: "2024-01-01T00:00:00Z",
						modified_on: "2024-01-01T00:00:00Z",
					},
				});

				mockSubDomainRequest();
				mockUploadWorkerRequest();
				mockDeployWorkflow(expect);

				mockConfirm({
					text: "Do you want to continue?",
					result: true,
				});

				await runWrangler("deploy");

				expect(std.warn).toContain(
					'"workflow-one" (currently belongs to "other-worker-a")'
				);
				expect(std.warn).toContain(
					'"workflow-two" (currently belongs to "other-worker-b")'
				);
			});

			it("should skip workflow conflict check in non-interactive mode without --strict", async ({
				expect,
			}) => {
				setIsTTY(false);

				writeWranglerConfig({
					main: "index.js",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "my-workflow",
							class_name: "MyWorkflow",
						},
					],
				});
				await fs.promises.writeFile(
					"index.js",
					`
					import { WorkflowEntrypoint } from 'cloudflare:workers';
					export default {};
					export class MyWorkflow extends WorkflowEntrypoint {};
				`
				);

				// Note: we don't mock the workflows API endpoint - if it's called, the test will fail
				mockSubDomainRequest();
				mockUploadWorkerRequest();
				mockDeployWorkflow(expect, "my-workflow");

				await runWrangler("deploy");

				// Should deploy without warning (check was skipped)
				expect(std.warn).not.toContain(
					"already exist and belong to different workers"
				);
				expect(std.out).toContain("Uploaded test-name");
			});

			it("should abort deploy in non-interactive strict mode when workflow belongs to different worker", async ({
				expect,
			}) => {
				setIsTTY(false);

				writeWranglerConfig({
					main: "index.js",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "my-workflow",
							class_name: "MyWorkflow",
						},
					],
				});
				await fs.promises.writeFile(
					"index.js",
					`
					import { WorkflowEntrypoint } from 'cloudflare:workers';
					export default {};
					export class MyWorkflow extends WorkflowEntrypoint {};
				`
				);

				mockGetWorkflow({
					"my-workflow": {
						id: "existing-workflow-id",
						name: "my-workflow",
						script_name: "other-worker",
						class_name: "SomeClass",
						created_on: "2024-01-01T00:00:00Z",
						modified_on: "2024-01-01T00:00:00Z",
					},
				});

				await runWrangler("deploy --strict");

				expect(std.warn).toMatchInlineSnapshot(`
					"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mThe following workflow(s) already exist and belong to different workers:[0m

					    - "my-workflow" (currently belongs to "other-worker")

					  Deploying will reassign these workflows to "test-name". Workflow names must be unique per account.
					  If this reassignment is unintended, rename the workflow(s) in your wrangler.toml.

					"
				`);
				expect(std.err).toMatchInlineSnapshot(`
					"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mAborting the upload operation because of conflicts. To override and upload anyway, remove the \`--strict\` flag[0m

					"
				`);
				expect(std.out).not.toContain("Uploaded");
				expect(process.exitCode).not.toBe(0);
			});
		});
	});
});
