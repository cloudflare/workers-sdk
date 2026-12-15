import fs from "node:fs";
import * as streams from "@cloudflare/cli-shared-helpers/streams";
import {
	mockCreateDate,
	mockEndDate,
	mockModifiedDate,
	mockQueuedDate,
	mockStartDate,
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import { afterEach, describe, it, vi } from "vitest";
import { endEventLoop } from "./helpers/end-event-loop";
import { mockAccountId, mockApiToken } from "./helpers/mock-account-id";
import { mockConsoleMethods } from "./helpers/mock-console";
import { clearDialogs } from "./helpers/mock-dialogs";
import { msw } from "./helpers/msw";
import { runWrangler } from "./helpers/run-wrangler";
import { writeWorkerSource } from "./helpers/write-worker-source";
import type {
	Instance,
	InstanceStatusAndLogs,
	Workflow,
} from "../workflows/types";
import type { RawConfig } from "@cloudflare/workers-utils/config";
import type { ExpectStatic } from "vitest";

describe("wrangler workflows", () => {
	const std = mockConsoleMethods();
	runInTempDir();
	mockAccountId();
	mockApiToken();
	afterEach(() => {
		clearDialogs();
	});

	const mockGetInstances = async (instances: Instance[]) => {
		msw.use(
			http.get(
				`*/accounts/:accountId/workflows/some-workflow/instances`,
				async () => {
					return HttpResponse.json({
						success: true,
						errors: [],
						messages: [],
						result: instances,
					});
				},
				{ once: true }
			)
		);
	};

	const createServiceUnavailableResponse = () =>
		HttpResponse.json(
			{
				success: false,
				errors: [{ code: 10013, message: "Service unavailable" }],
				messages: [],
				result: null,
			},
			{ status: 503 }
		);

	/** Makes the next request to `path` fail once, before later handlers run. */
	const mockTransientFailure = (
		path: string,
		failure: "503" | "disconnect"
	) => {
		msw.use(
			http.get(
				path,
				() =>
					failure === "503"
						? createServiceUnavailableResponse()
						: HttpResponse.error(),
				{ once: true }
			)
		);
	};

	const mockChangeStatusRequest = async (
		expect: ExpectStatic,
		expectedInstance: string,
		expectedBody?: Record<string, unknown>,
		result: unknown = {}
	) => {
		msw.use(
			http.patch(
				`*/accounts/:accountId/workflows/some-workflow/instances/:instanceId/status`,
				async ({ params, request }) => {
					expect(params.instanceId).toEqual(expectedInstance);
					if (expectedBody) {
						expect(await request.json()).toEqual(expectedBody);
					}
					return HttpResponse.json({
						success: true,
						errors: [],
						messages: [],
						result,
					});
				},
				{ once: true }
			)
		);
	};

	const mockSendEventRequest = async (
		expect: ExpectStatic,
		expectedInstance: string,
		event: string,
		result: unknown = {}
	) => {
		msw.use(
			http.post(
				`*/accounts/:accountId/workflows/some-workflow/instances/:instanceId/events/:event`,
				async ({ params }) => {
					expect(params.instanceId).toEqual(expectedInstance);
					expect(params.event).toEqual(event);
					return HttpResponse.json({
						success: true,
						errors: [],
						messages: [],
						result,
					});
				},
				{ once: true }
			)
		);
	};

	const mockDeleteWorkflowRequest = async (
		expect: ExpectStatic,
		workflowName: string,
		result: unknown = {}
	) => {
		msw.use(
			http.delete(
				`*/accounts/:accountId/workflows/:workflowName`,
				async ({ params }) => {
					expect(params.workflowName).toEqual(workflowName);
					return HttpResponse.json({
						success: true,
						errors: [],
						messages: [],
						result,
					});
				},
				{ once: true }
			)
		);
	};

	const mockInstancesTerminateAll = async (
		expect: ExpectStatic,
		expectedWorkflow: string,
		responseStatus: "ok" | "already_running",
		queryStatus: string | null = null
	) => {
		msw.use(
			http.put(
				`*/accounts/:accountId/workflows/:workflowName/instances/terminate`,
				async ({ params, request }) => {
					const maybeStatus = new URL(request.url).searchParams.get("status");
					expect(maybeStatus).toStrictEqual(queryStatus);
					expect(params.workflowName).toEqual(expectedWorkflow);
					return HttpResponse.json({
						success: true,
						errors: [],
						messages: [],
						result: {
							status: responseStatus,
						},
					});
				},
				{ once: true }
			)
		);
	};

	describe("help", () => {
		it("should show help when no argument is passed", async ({ expect }) => {
			writeWranglerConfig();

			await runWrangler(`workflows`);
			await endEventLoop();

			expect(std.out).toMatchInlineSnapshot(
				`
				"wrangler workflows

				🔁 Manage Workflows

				COMMANDS
				  wrangler workflows list                     List Workflows associated to account
				  wrangler workflows describe <name>          Describe Workflow resource
				  wrangler workflows delete <name>            Delete workflow - when deleting a workflow, it will also delete it's own instances
				  wrangler workflows trigger <name> [params]  Trigger a workflow, creating a new instance. Can optionally take a JSON string to pass a parameter into the workflow instance
				  wrangler workflows instances                Manage Workflow instances

				GLOBAL FLAGS
				  -c, --config          Path to Wrangler configuration file  [string]
				      --cwd             Run as if Wrangler was started in the specified directory instead of the current working directory  [string]
				  -e, --env             Environment to use for operations, and for selecting .env and .dev.vars files  [string]
				      --env-file        Path to an .env file to load - can be specified multiple times - values from earlier files are overridden by values in later files  [array]
				  -h, --help            Show help  [boolean]
				      --install-skills  Install Cloudflare skills for detected AI coding agents before running the command  [boolean] [default: false]
				      --profile         Use a specific auth profile  [string]
				  -v, --version         Show version number  [boolean]"
			`
			);
		});
	});

	describe("instances help", () => {
		it("should show instance help when no argument is passed", async ({
			expect,
		}) => {
			writeWranglerConfig();

			await runWrangler(`workflows instances`);
			await endEventLoop();

			expect(std.out).toMatchInlineSnapshot(`
				"wrangler workflows instances

				Manage Workflow instances

				COMMANDS
				  wrangler workflows instances list <name>             Instance related commands (list, describe, terminate, pause, resume)
				  wrangler workflows instances describe <name> [id]    Describe a workflow instance - see its logs, retries and errors
				  wrangler workflows instances send-event <name> <id>  Send an event to a workflow instance
				  wrangler workflows instances terminate <name> <id>   Terminate a workflow instance
				  wrangler workflows instances restart <name> <id>     Restart a workflow instance
				  wrangler workflows instances pause <name> <id>       Pause a workflow instance
				  wrangler workflows instances resume <name> <id>      Resume a workflow instance
				  wrangler workflows instances delete <name> [id..]    Delete workflow instances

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

	describe("list", () => {
		const mockWorkflows: Workflow[] = [
			{
				class_name: "wf_class_1",
				created_on: mockCreateDate.toISOString(),
				id: "wf_id_1",
				modified_on: mockModifiedDate.toISOString(),
				name: "wf_1",
				script_name: "wf_script_1",
			},
			{
				class_name: "wf_class_2",
				created_on: mockCreateDate.toISOString(),
				id: "wf_id_2",
				modified_on: mockModifiedDate.toISOString(),
				name: "wf_2",
				script_name: "wf_script_2",
			},
		];

		const mockGetWorkflows = async (workflows: Workflow[]) => {
			msw.use(
				http.get(
					`*/accounts/:accountId/workflows`,
					async () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: workflows,
						});
					},
					{ once: true }
				)
			);
		};

		it("should get the list of workflows", async ({ expect }) => {
			writeWranglerConfig();
			await mockGetWorkflows(mockWorkflows);

			await runWrangler(`workflows list`);
			expect(std.info).toMatchInlineSnapshot(
				`"Showing 2 workflows from page 1:"`
			);
			expect(std.out).toMatchInlineSnapshot(
				`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				┌─┬─┬─┬─┬─┐
				│ Name │ Script name │ Class name │ Created │ Modified │
				├─┼─┼─┼─┼─┤
				│ wf_1 │ wf_script_1 │ wf_class_1 │ [mock-create-date] │ [mock-modified-date] │
				├─┼─┼─┼─┼─┤
				│ wf_2 │ wf_script_2 │ wf_class_2 │ [mock-create-date] │ [mock-modified-date] │
				└─┴─┴─┴─┴─┘"
			`
			);
		});

		it("should output the raw workflows as JSON with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockGetWorkflows(mockWorkflows);

			await runWrangler(`workflows list --json`);

			expect(std.info).toMatchInlineSnapshot(`""`);
			expect(JSON.parse(std.out)).toEqual(mockWorkflows);
		});

		it("should match the table ordering with --json", async ({ expect }) => {
			writeWranglerConfig();
			await mockGetWorkflows([
				{
					...mockWorkflows[0],
					name: "older",
					created_on: "2024-01-01T00:00:00Z",
				},
				{
					...mockWorkflows[1],
					name: "newer",
					created_on: "2024-06-01T00:00:00Z",
				},
			]);

			await runWrangler(`workflows list --json`);

			// Newest first, same as the formatted table.
			expect(
				JSON.parse(std.out).map((workflow: Workflow) => workflow.name)
			).toEqual(["newer", "older"]);
		});

		it("should output an empty array with --json when there are no workflows", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockGetWorkflows([]);

			await runWrangler(`workflows list --json`);

			expect(JSON.parse(std.out)).toEqual([]);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});
	});

	describe("describe", () => {
		const mockWorkflow: Workflow = {
			class_name: "wf_class_1",
			created_on: mockCreateDate.toISOString(),
			id: "wf_id_1",
			modified_on: mockModifiedDate.toISOString(),
			name: "some-workflow",
			script_name: "wf_script_1",
		};

		const mockVersions = [
			{
				id: "version_1",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "wf_id_1",
			},
		];

		const mockDescribeWorkflow = async (
			versions = mockVersions,
			workflow = mockWorkflow
		) => {
			msw.use(
				http.get(
					`*/accounts/:accountId/workflows/some-workflow`,
					async () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: workflow,
						});
					},
					{ once: true }
				),
				http.get(
					`*/accounts/:accountId/workflows/some-workflow/versions`,
					async () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: versions,
						});
					},
					{ once: true }
				)
			);
		};

		// The default output is rendered with `logRaw`, which bypasses the console
		// mock, so only the `--json` path is asserted on here.
		it("should output the raw workflow as JSON with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockDescribeWorkflow();

			await runWrangler(`workflows describe some-workflow --json`);
			expect(JSON.parse(std.out)).toEqual({
				...mockWorkflow,
				latest_version: mockVersions[0],
			});
		});

		it("should report a null latest_version when there are no versions", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockDescribeWorkflow([]);

			await runWrangler(`workflows describe some-workflow --json`);
			expect(JSON.parse(std.out)).toEqual({
				...mockWorkflow,
				latest_version: null,
			});
		});

		it("should print the jurisdiction of a workflow that has one", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockDescribeWorkflow(mockVersions, {
				...mockWorkflow,
				jurisdiction: "eu",
			});
			const stdoutWrite = vi
				.spyOn(streams.stdout, "write")
				.mockImplementation(() => true);

			await runWrangler(`workflows describe some-workflow`);

			expect(stdoutWrite.mock.calls.join("")).toMatch(/Jurisdiction:\s+eu/);
		});

		it("should not print a jurisdiction for a workflow without one", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockDescribeWorkflow();
			const stdoutWrite = vi
				.spyOn(streams.stdout, "write")
				.mockImplementation(() => true);

			await runWrangler(`workflows describe some-workflow`);

			const output = stdoutWrite.mock.calls.join("");
			expect(output).toContain("Class Name:");
			expect(output).not.toContain("Jurisdiction");
		});
	});

	describe("instances list", () => {
		const mockInstances: Instance[] = [
			{
				id: "a",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "complete",
			},
			{
				id: "b",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "errored",
			},
			{
				id: "c",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "paused",
			},
			{
				id: "d",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "queued",
			},
			{
				id: "d",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "running",
			},
			{
				id: "e",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "terminated",
			},
			{
				id: "f",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "waiting",
			},
			{
				id: "g",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "waitingForPause",
			},
		];

		it("should get the list of instances given a name", async ({ expect }) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);

			await runWrangler(`workflows instances list some-workflow`);
			expect(std.info).toMatchInlineSnapshot(
				`"Showing 8 instances from page 1:"`
			);
			expect(std.out).toMatchInlineSnapshot(
				`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				┌─┬─┬─┬─┬─┐
				│ Instance ID │ Version │ Created │ Modified │ Status │
				├─┼─┼─┼─┼─┤
				│ a │ c │ [mock-create-date] │ [mock-modified-date] │ ✅ Completed │
				├─┼─┼─┼─┼─┤
				│ b │ c │ [mock-create-date] │ [mock-modified-date] │ ❌ Errored │
				├─┼─┼─┼─┼─┤
				│ c │ c │ [mock-create-date] │ [mock-modified-date] │ ⏸️ Paused │
				├─┼─┼─┼─┼─┤
				│ d │ c │ [mock-create-date] │ [mock-modified-date] │ ⌛ Queued │
				├─┼─┼─┼─┼─┤
				│ d │ c │ [mock-create-date] │ [mock-modified-date] │ ▶ Running │
				├─┼─┼─┼─┼─┤
				│ e │ c │ [mock-create-date] │ [mock-modified-date] │ 🚫 Terminated │
				├─┼─┼─┼─┼─┤
				│ f │ c │ [mock-create-date] │ [mock-modified-date] │ ⏰ Waiting │
				├─┼─┼─┼─┼─┤
				│ g │ c │ [mock-create-date] │ [mock-modified-date] │ ⏱️ Waiting for Pause │
				└─┴─┴─┴─┴─┘"
			`
			);
		});

		describe("date filtering", () => {
			/** Captures the query string the command sends to the Workflows API. */
			const mockGetInstancesCapturingQuery = (
				instances: Instance[] = []
			): { getSearchParams: () => URLSearchParams | undefined } => {
				let searchParams: URLSearchParams | undefined;
				msw.use(
					http.get(
						`*/accounts/:accountId/workflows/some-workflow/instances`,
						async ({ request }) => {
							searchParams = new URL(request.url).searchParams;
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: instances,
							});
						},
						{ once: true }
					)
				);
				return { getSearchParams: () => searchParams };
			};

			it("sends date_start and date_end as UTC ISO 8601", async ({
				expect,
			}) => {
				writeWranglerConfig();
				const { getSearchParams } = mockGetInstancesCapturingQuery([
					mockInstances[0],
				]);

				await runWrangler(
					`workflows instances list some-workflow --date-start 2026-01-01T13:00:00Z --date-end 2026-01-31T13:00:00Z`
				);

				const searchParams = getSearchParams();
				expect(searchParams?.get("date_start")).toEqual(
					"2026-01-01T13:00:00.000Z"
				);
				expect(searchParams?.get("date_end")).toEqual(
					"2026-01-31T13:00:00.000Z"
				);
			});

			it("normalises a date-only value to a UTC timestamp", async ({
				expect,
			}) => {
				writeWranglerConfig();
				const { getSearchParams } = mockGetInstancesCapturingQuery([
					mockInstances[0],
				]);

				await runWrangler(
					`workflows instances list some-workflow --date-start 2026-01-01`
				);

				expect(getSearchParams()?.get("date_start")).toEqual(
					"2026-01-01T00:00:00.000Z"
				);
			});

			it("expands a date-only end bound to cover the whole UTC day", async ({
				expect,
			}) => {
				writeWranglerConfig();
				const { getSearchParams } = mockGetInstancesCapturingQuery([
					mockInstances[0],
				]);

				await runWrangler(
					`workflows instances list some-workflow --date-start 2026-01-01 --date-end 2026-01-31`
				);

				const searchParams = getSearchParams();
				expect(searchParams?.get("date_start")).toEqual(
					"2026-01-01T00:00:00.000Z"
				);
				// Without this an instance created on Jan 31 at 09:00 would be omitted.
				expect(searchParams?.get("date_end")).toEqual(
					"2026-01-31T23:59:59.999Z"
				);
			});

			it("treats the same date for both bounds as that whole day", async ({
				expect,
			}) => {
				writeWranglerConfig();
				const { getSearchParams } = mockGetInstancesCapturingQuery([
					mockInstances[0],
				]);

				await runWrangler(
					`workflows instances list some-workflow --date-start 2026-01-31 --date-end 2026-01-31`
				);

				const searchParams = getSearchParams();
				expect(searchParams?.get("date_start")).toEqual(
					"2026-01-31T00:00:00.000Z"
				);
				expect(searchParams?.get("date_end")).toEqual(
					"2026-01-31T23:59:59.999Z"
				);
			});

			/** Runs `fn` with a fixed non-UTC host timezone. */
			const withHostTimezone = async (tz: string, fn: () => Promise<void>) => {
				const original = process.env.TZ;
				process.env.TZ = tz;
				try {
					await fn();
				} finally {
					if (original === undefined) {
						delete process.env.TZ;
					} else {
						process.env.TZ = original;
					}
				}
			};

			it("treats an offset-less time as UTC regardless of host timezone", async ({
				expect,
			}) => {
				writeWranglerConfig();

				// Date.parse would read this as local time, shifting the bound by the
				// host offset, so the result must not depend on the runner's zone.
				for (const tz of ["Asia/Tokyo", "America/New_York", "UTC"]) {
					await withHostTimezone(tz, async () => {
						const { getSearchParams } = mockGetInstancesCapturingQuery([
							mockInstances[0],
						]);

						await runWrangler(
							`workflows instances list some-workflow --date-start 2026-01-01T13:00:00`
						);

						expect(getSearchParams()?.get("date_start")).toEqual(
							"2026-01-01T13:00:00.000Z"
						);
					});
				}
			});

			it("honours an explicit UTC offset regardless of host timezone", async ({
				expect,
			}) => {
				writeWranglerConfig();

				for (const tz of ["Asia/Tokyo", "UTC"]) {
					await withHostTimezone(tz, async () => {
						const { getSearchParams } = mockGetInstancesCapturingQuery([
							mockInstances[0],
						]);

						await runWrangler(
							`workflows instances list some-workflow --date-start 2026-01-01T13:00:00-05:00`
						);

						expect(getSearchParams()?.get("date_start")).toEqual(
							"2026-01-01T18:00:00.000Z"
						);
					});
				}
			});

			it("leaves an end bound with an explicit time exact", async ({
				expect,
			}) => {
				writeWranglerConfig();
				const { getSearchParams } = mockGetInstancesCapturingQuery([
					mockInstances[0],
				]);

				await runWrangler(
					`workflows instances list some-workflow --date-end 2026-01-31T09:00:00Z`
				);

				expect(getSearchParams()?.get("date_end")).toEqual(
					"2026-01-31T09:00:00.000Z"
				);
			});

			it("omits date params when the flags are not provided", async ({
				expect,
			}) => {
				writeWranglerConfig();
				const { getSearchParams } = mockGetInstancesCapturingQuery([
					mockInstances[0],
				]);

				await runWrangler(`workflows instances list some-workflow`);

				const searchParams = getSearchParams();
				expect(searchParams?.has("date_start")).toBe(false);
				expect(searchParams?.has("date_end")).toBe(false);
			});

			it("combines a date filter with a status filter", async ({ expect }) => {
				writeWranglerConfig();
				const { getSearchParams } = mockGetInstancesCapturingQuery([
					mockInstances[0],
				]);

				await runWrangler(
					`workflows instances list some-workflow --status complete --date-start 2026-01-01`
				);

				const searchParams = getSearchParams();
				expect(searchParams?.get("status")).toEqual("complete");
				expect(searchParams?.get("date_start")).toEqual(
					"2026-01-01T00:00:00.000Z"
				);
			});

			it("errors on an unparseable date", async ({ expect }) => {
				writeWranglerConfig();

				await expect(
					runWrangler(
						`workflows instances list some-workflow --date-start yesterday`
					)
				).rejects.toThrowErrorMatchingInlineSnapshot(
					`[Error: Looks like you have provided an invalid date "yesterday" for --date-start. Provide an ISO 8601 date or timestamp, for example 2026-01-01 or 2026-01-01T13:00:00Z.]`
				);
			});

			it("errors on a non-ISO date that Date.parse would accept", async ({
				expect,
			}) => {
				writeWranglerConfig();

				await expect(
					runWrangler(
						`workflows instances list some-workflow --date-start "January 1, 2026"`
					)
				).rejects.toThrowErrorMatchingInlineSnapshot(
					`[Error: Looks like you have provided an invalid date "January 1, 2026" for --date-start. Provide an ISO 8601 date or timestamp, for example 2026-01-01 or 2026-01-01T13:00:00Z.]`
				);
			});

			const impossibleDates = [
				{ date: "2026-02-30", reason: "a day beyond the end of the month" },
				{ date: "2026-02-29", reason: "Feb 29 in a non-leap year" },
				{ date: "2026-04-31", reason: "April 31" },
			];

			for (const { date, reason } of impossibleDates) {
				it(`errors rather than silently shifting the window for ${date} (${reason})`, async ({
					expect,
				}) => {
					writeWranglerConfig();

					await expect(
						runWrangler(
							`workflows instances list some-workflow --date-start ${date}`
						)
					).rejects.toThrow(
						`The date "${date}" provided for --date-start is not a real calendar date. Check the month and day.`
					);
				});
			}

			it("accepts a real leap day", async ({ expect }) => {
				writeWranglerConfig();
				const { getSearchParams } = mockGetInstancesCapturingQuery([
					mockInstances[0],
				]);

				await runWrangler(
					`workflows instances list some-workflow --date-start 2024-02-29`
				);

				expect(getSearchParams()?.get("date_start")).toEqual(
					"2024-02-29T00:00:00.000Z"
				);
			});

			it("converts a timestamp with a UTC offset", async ({ expect }) => {
				writeWranglerConfig();
				const { getSearchParams } = mockGetInstancesCapturingQuery([
					mockInstances[0],
				]);

				await runWrangler(
					`workflows instances list some-workflow --date-start 2026-01-01T23:00:00-05:00`
				);

				expect(getSearchParams()?.get("date_start")).toEqual(
					"2026-01-02T04:00:00.000Z"
				);
			});

			it("errors when date-start is after date-end", async ({ expect }) => {
				writeWranglerConfig();

				await expect(
					runWrangler(
						`workflows instances list some-workflow --date-start 2026-02-01 --date-end 2026-01-01`
					)
				).rejects.toThrowErrorMatchingInlineSnapshot(
					`[Error: --date-start (2026-02-01T00:00:00.000Z) must not be after --date-end (2026-01-01T23:59:59.999Z). Update --date-start or --date-end so --date-start is before or equal to --date-end.]`
				);
			});

			it("warns that no instances matched the filters", async ({ expect }) => {
				writeWranglerConfig();
				mockGetInstancesCapturingQuery([]);

				await runWrangler(
					`workflows instances list some-workflow --date-start 2026-01-01`
				);

				expect(std.warn).toContain(
					'No instances in workflow "some-workflow" matched the provided filters.'
				);
			});
		});

		it("should output the raw instances as JSON with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);

			await runWrangler(`workflows instances list some-workflow --json`);

			expect(std.info).toMatchInlineSnapshot(`""`);
			expect(JSON.parse(std.out)).toEqual(mockInstances);
		});

		it("should still honour --reverse with --json", async ({ expect }) => {
			writeWranglerConfig();
			await mockGetInstances([
				{
					id: "older",
					created_on: mockCreateDate.toISOString(),
					modified_on: mockModifiedDate.toISOString(),
					workflow_id: "b",
					version_id: "c",
					status: "complete",
				},
				{
					id: "newer",
					created_on: mockModifiedDate.toISOString(),
					modified_on: mockModifiedDate.toISOString(),
					workflow_id: "b",
					version_id: "c",
					status: "complete",
				},
			]);

			await runWrangler(
				`workflows instances list some-workflow --json --reverse`
			);

			expect(
				JSON.parse(std.out).map((instance: Instance) => instance.id)
			).toEqual(["older", "newer"]);
		});

		it("should output an empty array with --json when there are no instances", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockGetInstances([]);

			await runWrangler(`workflows instances list some-workflow --json`);

			expect(JSON.parse(std.out)).toEqual([]);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should retry after a transient 503 response", async ({ expect }) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);
			mockTransientFailure(
				`*/accounts/:accountId/workflows/some-workflow/instances`,
				"503"
			);

			await runWrangler(`workflows instances list some-workflow --json`);

			expect(JSON.parse(std.out)).toEqual(mockInstances);
		});

		it("should retry after a dropped connection", async ({ expect }) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);
			mockTransientFailure(
				`*/accounts/:accountId/workflows/some-workflow/instances`,
				"disconnect"
			);

			await runWrangler(`workflows instances list some-workflow --json`);

			expect(JSON.parse(std.out)).toEqual(mockInstances);
		});

		it("should keep Retry-After notices out of --json output", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);
			msw.use(
				http.get(
					`*/accounts/:accountId/workflows/some-workflow/instances`,
					() =>
						HttpResponse.json(
							{
								success: false,
								errors: [{ code: 10013, message: "Service unavailable" }],
								messages: [],
								result: null,
							},
							{ status: 503, headers: { "Retry-After": "0" } }
						),
					{ once: true }
				)
			);

			await runWrangler(`workflows instances list some-workflow --json`);

			expect(JSON.parse(std.out)).toEqual(mockInstances);
			expect(std.info).toBe("");
			expect(std.warn).toContain(
				'Received a "Retry-After" header from the Cloudflare API.'
			);
		});

		it("should keep the requested page when retrying", async ({ expect }) => {
			writeWranglerConfig();
			const [firstPage, secondPage] = [mockInstances[0], mockInstances[1]];
			let secondPageFailed = false;
			msw.use(
				http.get(
					`*/accounts/:accountId/workflows/some-workflow/instances`,
					({ request }) => {
						const cursor = new URL(request.url).searchParams.get("cursor");
						if (cursor === "page-2" && !secondPageFailed) {
							secondPageFailed = true;
							return createServiceUnavailableResponse();
						}
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: cursor === "page-2" ? [secondPage] : [firstPage],
							result_info: cursor === "page-2" ? {} : { cursor: "page-2" },
						});
					}
				)
			);

			await runWrangler(
				`workflows instances list some-workflow --page 2 --json`
			);

			expect(secondPageFailed).toBe(true);
			expect(JSON.parse(std.out)).toEqual([secondPage]);
		});

		it("should surface a persistent failure after retrying", async ({
			expect,
		}) => {
			writeWranglerConfig();
			let requests = 0;
			msw.use(
				http.get(
					`*/accounts/:accountId/workflows/some-workflow/instances`,
					() => {
						requests++;
						return createServiceUnavailableResponse();
					}
				)
			);

			await expect(
				runWrangler(`workflows instances list some-workflow --json`)
			).rejects.toThrow(
				"A request to the Cloudflare API (/accounts/some-account-id/workflows/some-workflow/instances) failed."
			);
			expect(requests).toBe(3);
		});
	});

	describe("instances describe", () => {
		const mockDescribeInstances = async () => {
			const mockResponse = {
				end: mockEndDate.toISOString(),
				output: "string",
				params: {},
				queued: mockQueuedDate.toISOString(),
				start: mockStartDate.toISOString(),
				status: "queued",
				success: true,
				trigger: {
					source: "unknown",
				},
				versionId: "14707576-2549-4848-82ed-f68f8a1b47c7",
				steps: [
					{
						type: "waitForEvent",
						end: mockEndDate.toISOString(),
						name: "event",
						finished: true,
						output: {},
						start: mockStartDate.toISOString(),
					},
					{
						attempts: [
							{
								end: mockEndDate.toISOString(),
								error: {
									message: "string",
									name: "string",
								},
								start: mockStartDate.toISOString(),
								success: true,
							},
						],
						config: {
							retries: {
								backoff: "constant",
								delay: "string",
								limit: 0,
							},
							timeout: "string",
						},
						end: mockEndDate.toISOString(),
						name: "string",
						output: {},
						start: mockStartDate.toISOString(),
						success: true,
						type: "step",
					},
				],
			};

			msw.use(
				http.get(
					`*/accounts/:accountId/workflows/some-workflow/instances/:instanceId`,
					async () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: mockResponse,
						});
					},
					{ once: true }
				),
				http.get(
					`*/accounts/:accountId/workflows/some-workflow/instances`,
					async () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: [mockResponse],
						});
					},
					{ once: true }
				)
			);
		};

		it("should retry the instance request after a transient failure", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockDescribeInstances();
			mockTransientFailure(
				`*/accounts/:accountId/workflows/some-workflow/instances/:instanceId`,
				"503"
			);

			await runWrangler(
				`workflows instances describe some-workflow bar --json`
			);

			expect(JSON.parse(std.out).id).toEqual("bar");
		});

		it("should retry resolving the latest instance after a dropped connection", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockDescribeInstances();
			mockTransientFailure(
				`*/accounts/:accountId/workflows/some-workflow/instances`,
				"disconnect"
			);

			await runWrangler(`workflows instances describe some-workflow --json`);

			expect(JSON.parse(std.out).status).toEqual("queued");
		});

		it("should describe the bar instance given a name", async ({ expect }) => {
			writeWranglerConfig();
			await mockDescribeInstances();

			await runWrangler(`workflows instances describe some-workflow bar`);
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				  Name:      event
				  Type:      👀 Waiting for event
				  Start:     [mock-start-date]
				  End:       [mock-end-date]
				  Duration:  4 years
				  Output:    {}
				  Name:      string
				  Type:      🎯 Step
				  Start:     [mock-start-date]
				  End:       [mock-end-date]
				  Duration:  4 years
				  Success:   ✅ Yes
				  Output:    {}
				┌─┬─┬─┬─┬─┐
				│ Start │ End │ Duration │ State │ Error │
				├─┼─┼─┼─┼─┤
				│ [mock-start-date] │ [mock-end-date] │ 4 years │ ✅ Success │ string: string │
				└─┴─┴─┴─┴─┘"
			`);
		});

		it("should describe the latest instance if none is given", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockDescribeInstances();

			await runWrangler(`workflows instances describe some-workflow`);
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				  Name:      event
				  Type:      👀 Waiting for event
				  Start:     [mock-start-date]
				  End:       [mock-end-date]
				  Duration:  4 years
				  Output:    {}
				  Name:      string
				  Type:      🎯 Step
				  Start:     [mock-start-date]
				  End:       [mock-end-date]
				  Duration:  4 years
				  Success:   ✅ Yes
				  Output:    {}
				┌─┬─┬─┬─┬─┐
				│ Start │ End │ Duration │ State │ Error │
				├─┼─┼─┼─┼─┤
				│ [mock-start-date] │ [mock-end-date] │ 4 years │ ✅ Success │ string: string │
				└─┴─┴─┴─┴─┘"
			`);
		});

		it("should output the raw instance as JSON with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockDescribeInstances();

			await runWrangler(
				`workflows instances describe some-workflow bar --json`
			);

			const output = JSON.parse(std.out);
			// The API payload omits the instance id, so it is added back.
			expect(output.id).toEqual("bar");
			expect(output.status).toEqual("queued");
			expect(output.start).toEqual(mockStartDate.toISOString());
			expect(output.trigger).toEqual({ source: "unknown" });
			expect(output.steps).toHaveLength(2);
			expect(output).not.toHaveProperty("Duration");
		});

		it("should ignore --truncate-output-limit with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockDescribeInstances();

			await runWrangler(
				`workflows instances describe some-workflow bar --json --truncate-output-limit 1`
			);

			const output = JSON.parse(std.out);
			expect(output.steps[0].output).toEqual({});
			expect(std.out).not.toContain("[...output truncated]");
		});

		it("should describe a waiting step with dynamic retry delay without crashing", async ({
			expect,
		}) => {
			writeWranglerConfig();
			const mockResponse = {
				end: null,
				output: null,
				params: {},
				queued: mockQueuedDate.toISOString(),
				start: mockStartDate.toISOString(),
				status: "running",
				success: null,
				trigger: {
					source: "unknown",
				},
				versionId: "14707576-2549-4848-82ed-f68f8a1b47c7",
				steps: [
					{
						attempts: [
							{
								end: mockEndDate.toISOString(),
								error: {
									message: "boom",
									name: "Error",
								},
								start: mockStartDate.toISOString(),
								success: false,
							},
						],
						config: {
							retries: {
								backoff: "constant",
								delay: "[dynamic]",
								limit: 3,
							},
							timeout: "30 seconds",
						},
						name: "flaky",
						output: null,
						start: mockStartDate.toISOString(),
						success: null,
						type: "step",
					},
				],
			};

			msw.use(
				http.get(
					`*/accounts/:accountId/workflows/some-workflow/instances/:instanceId`,
					async () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: mockResponse,
						});
					}
				)
			);

			await runWrangler(`workflows instances describe some-workflow bar`);

			expect(std.out).toContain("Retries At:  unknown (dynamic delay)");
			expect(std.err).not.toContain("Invalid time value");
		});

		it("should describe a waiting step with a missing attempt end without crashing", async ({
			expect,
		}) => {
			writeWranglerConfig();
			msw.use(
				http.get(
					`*/accounts/:accountId/workflows/some-workflow/instances/:instanceId`,
					async () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: {
								end: null,
								output: null,
								params: {},
								queued: mockQueuedDate.toISOString(),
								start: mockStartDate.toISOString(),
								status: "running",
								success: null,
								trigger: { source: "unknown" },
								versionId: "14707576-2549-4848-82ed-f68f8a1b47c7",
								steps: [
									{
										attempts: [
											{
												end: null,
												error: { message: "boom", name: "Error" },
												start: mockStartDate.toISOString(),
												success: false,
											},
										],
										config: {
											retries: {
												backoff: "constant",
												delay: "30 seconds",
												limit: 3,
											},
											timeout: "30 seconds",
										},
										name: "flaky",
										output: null,
										start: mockStartDate.toISOString(),
										success: null,
										type: "step",
									},
								],
							},
						});
					}
				)
			);

			await runWrangler(`workflows instances describe some-workflow bar`);

			expect(std.out).toContain("Retries At:  unknown");
			expect(std.err).not.toContain("Invalid time value");
		});
		it("should describe a running instance and steps with duration calculated up to now", async ({
			expect,
		}) => {
			writeWranglerConfig();
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
			vi.setSystemTime(new Date("2026-09-10T12:00:00.000Z"));

			const runningResponse: InstanceStatusAndLogs = {
				end: null,
				error: null,
				params: {},
				queued: "2026-09-10T11:50:00.000Z",
				start: "2026-09-10T11:55:00.000Z",
				status: "running",
				success: null,
				trigger: {
					source: "unknown",
				},
				versionId: "14707576-2549-4848-82ed-f68f8a1b47c7",
				steps: [
					{
						attempts: [
							{
								end: null,
								error: null,
								start: "2026-09-10T11:58:00.000Z",
								success: null,
							},
						],
						config: {
							retries: {
								backoff: "constant",
								delay: "10 seconds",
								limit: 3,
							},
							timeout: "10 minutes",
						},
						end: null,
						name: "running-step",
						output: null,
						start: "2026-09-10T11:58:00.000Z",
						success: null,
						type: "step",
					},
				],
			};

			msw.use(
				http.get(
					`*/accounts/:accountId/workflows/some-workflow/instances/:instanceId`,
					async () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: runningResponse,
						});
					},
					{ once: true }
				)
			);

			try {
				await runWrangler(
					`workflows instances describe some-workflow running-instance`
				);
				expect(std.out).toContain("Duration:  2 minutes");
				expect(std.out).toContain("│ 2 minutes │ 🔄 Working │");
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe("instances send-event", () => {
		const mockInstances: Instance[] = [
			{
				id: "foo",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "running",
			},
		];

		it("should send an event without payload to the bar instance given a name", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);
			await mockSendEventRequest(expect, "bar", "my-event");

			await runWrangler(
				"workflows instances send-event some-workflow bar --type my-event"
			);
			expect(std.info).toMatchInlineSnapshot(
				`"📤 The event with type "my-event" was sent to the instance "bar" from some-workflow"`
			);
		});

		it("should send an event with payload to the bar instance given a name", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);
			await mockSendEventRequest(expect, "bar", "my-event");

			await runWrangler(
				`workflows instances send-event some-workflow bar --type my-event --payload '{"key": "value"}'`
			);
			expect(std.info).toMatchInlineSnapshot(
				`"📤 The event with type "my-event" and payload "{"key": "value"}" was sent to the instance "bar" from some-workflow"`
			);
		});

		it("should output the API response as JSON with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			const response = { accepted: true, event_id: "event-123" };
			await mockSendEventRequest(expect, "bar", "my-event", response);

			await runWrangler(
				"workflows instances send-event some-workflow bar --type my-event --json"
			);

			expect(JSON.parse(std.out)).toEqual(response);
		});
	});

	describe("instances pause", () => {
		const mockInstances: Instance[] = [
			{
				id: "foo",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "running",
			},
			{
				id: "bar",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "running",
			},
		];

		it("should get and pause the bar instance given a name", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);
			await mockChangeStatusRequest(expect, "bar");

			await runWrangler(`workflows instances pause some-workflow bar`);
			expect(std.info).toMatchInlineSnapshot(
				`"⏸️ The instance "bar" from some-workflow was paused successfully"`
			);
		});

		it("should output JSON with --json", async ({ expect }) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);
			const response = { id: "bar", status: "paused" };
			await mockChangeStatusRequest(expect, "bar", undefined, response);

			await runWrangler(`workflows instances pause some-workflow bar --json`);
			expect(std.info).toMatchInlineSnapshot(`""`);
			expect(JSON.parse(std.out)).toEqual(response);
		});
	});

	describe("instances resume", () => {
		const mockInstances: Instance[] = [
			{
				id: "foo",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "running",
			},
			{
				id: "bar",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "paused",
			},
		];

		it("should get and resume the bar instance given a name", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);
			await mockChangeStatusRequest(expect, "bar");

			await runWrangler(`workflows instances resume some-workflow bar`);
			expect(std.info).toMatchInlineSnapshot(
				`"🔄 The instance "bar" from some-workflow was resumed successfully"`
			);
		});

		it("should output the API response as JSON with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			const response = { id: "bar", status: "running" };
			await mockChangeStatusRequest(expect, "bar", undefined, response);

			await runWrangler(`workflows instances resume some-workflow bar --json`);

			expect(JSON.parse(std.out)).toEqual(response);
		});
	});

	describe("instances terminate", () => {
		const mockInstances: Instance[] = [
			{
				id: "foo",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "running",
			},
			{
				id: "bar",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "running",
			},
		];

		it("should get and terminate the bar instance given a name", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);
			await mockChangeStatusRequest(expect, "bar", {
				status: "terminate",
			});

			await runWrangler(`workflows instances terminate some-workflow bar`);
			expect(std.info).toMatchInlineSnapshot(
				`"🥷 The instance "bar" from some-workflow was terminated successfully"`
			);
		});

		it("should pass rollback when requested", async ({ expect }) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);
			await mockChangeStatusRequest(expect, "bar", {
				status: "terminate",
				rollback: true,
			});

			await runWrangler(
				`workflows instances terminate some-workflow bar --rollback`
			);
			expect(std.info).toMatchInlineSnapshot(
				`"🥷 The instance "bar" from some-workflow was terminated successfully"`
			);
		});

		it("should output the API response as JSON with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			const response = { id: "bar", status: "terminated" };
			await mockChangeStatusRequest(
				expect,
				"bar",
				{ status: "terminate" },
				response
			);

			await runWrangler(
				`workflows instances terminate some-workflow bar --json`
			);

			expect(JSON.parse(std.out)).toEqual(response);
		});
	});

	describe("instances delete", () => {
		const mockDeleteInstances = (
			expect: ExpectStatic,
			expectedIds: string[],
			result: {
				deleted: { id: string }[];
				errors: { id: string; code: number; message: string }[];
			} = { deleted: expectedIds.map((id) => ({ id })), errors: [] }
		) => {
			msw.use(
				http.post(
					`*/accounts/:accountId/workflows/:workflowName/instances/batch/delete`,
					async ({ request }) => {
						expect(await request.json()).toEqual({ instances: expectedIds });
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result,
						});
					},
					{ once: true }
				)
			);
		};

		it("should delete multiple instances, including cron-generated IDs", async ({
			expect,
		}) => {
			writeWranglerConfig();
			const cronId = "*/30 * * * *-1786001400000";
			mockDeleteInstances(expect, ["foo", cronId]);

			await runWrangler(
				`workflows instances delete some-workflow foo "${cronId}"`
			);
			expect(std.info).toContain(`"foo", "${cronId}"`);
		});

		it("should report per-instance errors after logging deletions", async ({
			expect,
		}) => {
			writeWranglerConfig();
			mockDeleteInstances(expect, ["foo", "bar"], {
				deleted: [{ id: "foo" }],
				errors: [{ id: "bar", code: 500, message: "delete failed" }],
			});

			await expect(
				runWrangler(`workflows instances delete some-workflow foo bar`)
			).rejects.toThrow(
				"Failed to delete 1 workflow instance(s):\n  - bar: delete failed"
			);
			expect(std.info).toContain('"foo"');
		});

		it("should output the raw batch result as JSON with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			mockDeleteInstances(expect, ["foo", "bar"]);

			await runWrangler(
				`workflows instances delete some-workflow foo bar --json`
			);
			expect(std.info).toMatchInlineSnapshot(`""`);
			expect(JSON.parse(std.out)).toEqual({
				deleted: [{ id: "foo" }, { id: "bar" }],
				errors: [],
			});
		});

		it("should keep Retry-After notices out of --json output when resolving latest", async ({
			expect,
		}) => {
			writeWranglerConfig();
			msw.use(
				http.get(
					`*/accounts/:accountId/workflows/some-workflow/instances`,
					() =>
						HttpResponse.json(
							{
								success: false,
								errors: [{ code: 10013, message: "Service unavailable" }],
								messages: [],
								result: null,
							},
							{ status: 503, headers: { "Retry-After": "0" } }
						),
					{ once: true }
				),
				http.get(
					`*/accounts/:accountId/workflows/some-workflow/instances`,
					() =>
						HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: [
								{
									id: "newest",
									created_on: mockCreateDate.toISOString(),
									modified_on: mockModifiedDate.toISOString(),
									workflow_id: "b",
									version_id: "c",
									status: "complete",
								},
							],
						}),
					{ once: true }
				)
			);
			mockDeleteInstances(expect, ["newest"]);

			await runWrangler(
				`workflows instances delete some-workflow latest --json`
			);

			expect(JSON.parse(std.out)).toEqual({
				deleted: [{ id: "newest" }],
				errors: [],
			});
			expect(std.info).toBe("");
			expect(std.warn).toContain(
				'Received a "Retry-After" header from the Cloudflare API.'
			);
		});

		it("should emit JSON and still fail on a partial delete with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			mockDeleteInstances(expect, ["foo", "bar"], {
				deleted: [{ id: "foo" }],
				errors: [{ id: "bar", code: 500, message: "delete failed" }],
			});

			// The payload carries the per-instance errors, but the command must
			// still exit non-zero so scripts notice the partial failure.
			await expect(
				runWrangler(`workflows instances delete some-workflow foo bar --json`)
			).rejects.toThrow(
				"Failed to delete 1 workflow instance(s):\n  - bar: delete failed"
			);
			expect(JSON.parse(std.out)).toEqual({
				deleted: [{ id: "foo" }],
				errors: [{ id: "bar", code: 500, message: "delete failed" }],
			});
		});

		it("should read instance IDs from a JSON file", async ({ expect }) => {
			writeWranglerConfig();
			fs.writeFileSync("instance-ids.json", JSON.stringify(["bar"]));
			mockDeleteInstances(expect, ["foo", "bar"]);

			await runWrangler(
				"workflows instances delete some-workflow foo --filename instance-ids.json"
			);
			expect(std.info).toContain('"foo", "bar"');
		});

		it("should require at least one instance ID", async ({ expect }) => {
			writeWranglerConfig();
			await expect(
				runWrangler("workflows instances delete some-workflow")
			).rejects.toThrow("Provide at least one workflow instance ID");
		});

		it("should reject an invalid IDs file", async ({ expect }) => {
			writeWranglerConfig();
			fs.writeFileSync("instance-ids.json", JSON.stringify(["foo", 1]));
			await expect(
				runWrangler(
					"workflows instances delete some-workflow --filename instance-ids.json"
				)
			).rejects.toThrow(
				'Unexpected JSON input from "instance-ids.json". Expected an array of strings.'
			);
		});

		it("should reject more than 100 combined instances", async ({ expect }) => {
			writeWranglerConfig();
			const ids = Array.from({ length: 100 }, (_, i) => `instance-${i}`);
			fs.writeFileSync("instance-ids.json", JSON.stringify(["overflow"]));
			await expect(
				runWrangler(
					`workflows instances delete some-workflow ${ids.join(" ")} --filename instance-ids.json`
				)
			).rejects.toThrow(
				"You can delete at most 100 workflow instances at a time"
			);
		});
	});

	describe("instances restart", () => {
		const mockInstances: Instance[] = [
			{
				id: "foo",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "running",
			},
			{
				id: "bar",
				created_on: mockCreateDate.toISOString(),
				modified_on: mockModifiedDate.toISOString(),
				workflow_id: "b",
				version_id: "c",
				status: "running",
			},
		];

		it("should get and restart the bar instance given a name", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockGetInstances(mockInstances);
			await mockChangeStatusRequest(expect, "bar");

			await runWrangler(`workflows instances restart some-workflow bar`);
			expect(std.info).toMatchInlineSnapshot(
				`"🥷 The instance "bar" from some-workflow was restarted successfully"`
			);
		});

		it("should output the API response as JSON with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			const response = { id: "bar", status: "queued" };
			await mockChangeStatusRequest(expect, "bar", undefined, response);

			await runWrangler(`workflows instances restart some-workflow bar --json`);

			expect(JSON.parse(std.out)).toEqual(response);
		});

		it("should restart an instance from a specific step", async ({
			expect,
		}) => {
			writeWranglerConfig();

			msw.use(
				http.patch(
					`*/accounts/:accountId/workflows/some-workflow/instances/:instanceId/status`,
					async ({ params, request }) => {
						expect(params.instanceId).toEqual("bar");
						const body = (await request.json()) as Record<string, unknown>;
						expect(body).toEqual({
							status: "restart",
							from: {
								name: "process",
								count: 2,
								type: "do",
							},
						});
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: {},
						});
					},
					{ once: true }
				)
			);

			await runWrangler(
				`workflows instances restart some-workflow bar --from-step-name process --from-step-count 2 --from-step-type do`
			);
			expect(std.info).toMatchInlineSnapshot(
				`"🥷 The instance "bar" from some-workflow was restarted successfully"`
			);
		});

		it("should require a step name when restart step options are provided", async ({
			expect,
		}) => {
			writeWranglerConfig();

			await expect(
				runWrangler(
					`workflows instances restart some-workflow bar --from-step-type do`
				)
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: --from-step-name is required when using --from-step-count or --from-step-type]`
			);
		});

		it("should reject invalid restart step counts", async ({ expect }) => {
			writeWranglerConfig();

			await expect(
				runWrangler(
					`workflows instances restart some-workflow bar --from-step-name process --from-step-count 0`
				)
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: --from-step-count must be a positive integer]`
			);
		});
	});

	describe("instances terminate-all", () => {
		it("should be able to terminate - job created", async ({ expect }) => {
			writeWranglerConfig();
			await mockInstancesTerminateAll(expect, "some-workflow", "ok");

			await runWrangler(`workflows instances terminate-all some-workflow`);
			expect(std.info).toMatchInlineSnapshot(
				`"🥷 A job to terminate instances from Workflow "some-workflow"  has been started. It might take a few minutes to complete."`
			);
		});

		it("should output the raw job status as JSON with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockInstancesTerminateAll(
				expect,
				"some-workflow",
				"already_running"
			);

			await runWrangler(
				`workflows instances terminate-all some-workflow --json`
			);
			expect(std.info).toMatchInlineSnapshot(`""`);
			expect(JSON.parse(std.out)).toEqual({
				status: "already_running",
			});
		});

		it("should be able to terminate - job exists", async ({ expect }) => {
			writeWranglerConfig();
			await mockInstancesTerminateAll(expect, "some-workflow", "ok");

			await runWrangler(`workflows instances terminate-all some-workflow`);
			expect(std.info).toMatchInlineSnapshot(
				`"🥷 A job to terminate instances from Workflow "some-workflow"  has been started. It might take a few minutes to complete."`
			);
		});

		it("should be able to terminate - specific status, job created", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockInstancesTerminateAll(expect, "some-workflow", "ok", "queued");

			await runWrangler(
				`workflows instances terminate-all some-workflow --status queued`
			);
			expect(std.info).toMatchInlineSnapshot(
				`"🥷 A job to terminate instances from Workflow "some-workflow" with status "queued" has been started. It might take a few minutes to complete."`
			);
		});

		it("should be able to terminate - specific status, job exists", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockInstancesTerminateAll(
				expect,
				"some-workflow",
				"already_running",
				"queued"
			);

			await runWrangler(
				`workflows instances terminate-all some-workflow --status queued`
			);
			expect(std.info).toMatchInlineSnapshot(
				`"🥷 A job to terminate instances from Workflow "some-workflow" with status "queued" is already running. It might take a few minutes to complete."`
			);
		});

		it("invalid status", async ({ expect }) => {
			writeWranglerConfig();
			await expect(
				runWrangler(
					`workflows instances terminate-all some-workflow --status not-a-status`
				)
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Provided status "not-a-status" is not valid, it must be one of the following: queued, running, paused, waitingForPause, waiting.]`
			);
			expect(std.err).toMatchInlineSnapshot(
				`
				"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mProvided status "not-a-status" is not valid, it must be one of the following: queued, running, paused, waitingForPause, waiting.[0m

				"
			`
			);
		});
	});

	describe("trigger", () => {
		const mockTriggerWorkflow = async () => {
			msw.use(
				http.post(
					`*/accounts/:accountId/workflows/some-workflow/instances`,
					async () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: {
								id: "3c70754a-8435-4498-92ad-22e2e2c90853",
								status: "queued",
								version_id: "9e94c502-ca41-4342-a7f7-af96b444512c",
								workflow_id: "03e70e31-d7a4-4401-a629-6a4b6096cdfe",
							},
						});
					},
					{ once: true }
				)
			);
		};

		it("should trigger a workflow given a name", async ({ expect }) => {
			writeWranglerConfig();
			await mockTriggerWorkflow();

			await runWrangler(`workflows trigger some-workflow`);
			expect(std);
			expect(std.info).toMatchInlineSnapshot(
				`"🚀 Workflow instance "3c70754a-8435-4498-92ad-22e2e2c90853" has been queued successfully"`
			);
		});

		it("should output the raw created instance as JSON with --json", async ({
			expect,
		}) => {
			writeWranglerConfig();
			await mockTriggerWorkflow();

			await runWrangler(`workflows trigger some-workflow --json`);

			expect(std.info).toMatchInlineSnapshot(`""`);
			expect(JSON.parse(std.out)).toEqual({
				id: "3c70754a-8435-4498-92ad-22e2e2c90853",
				status: "queued",
				version_id: "9e94c502-ca41-4342-a7f7-af96b444512c",
				workflow_id: "03e70e31-d7a4-4401-a629-6a4b6096cdfe",
			});
		});
	});

	describe("delete", () => {
		it("should delete a workflow - green path", async ({ expect }) => {
			writeWranglerConfig();

			await mockDeleteWorkflowRequest(expect, "some-workflow");

			await runWrangler(`workflows delete some-workflow`);
			expect(std.out).toMatchInlineSnapshot(
				`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				✅ Workflow "some-workflow" removed successfully.
				 Note that running instances might take a few minutes to be properly terminated."
			`
			);
		});

		it("should output JSON with --json", async ({ expect }) => {
			writeWranglerConfig();
			const response = { deleted: true, workflow_id: "workflow-123" };
			await mockDeleteWorkflowRequest(expect, "some-workflow", response);

			await runWrangler(`workflows delete some-workflow --json`);
			expect(JSON.parse(std.out)).toEqual(response);
		});
	});

	describe("workflow binding validation", () => {
		it("should validate workflow binding with valid name", async ({
			expect,
		}) => {
			writeWorkerSource({ format: "ts" });
			writeWranglerConfig({
				main: "index.ts",
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "valid-workflow-name",
						class_name: "MyWorkflow",
						script_name: "external-script",
					},
				],
			});

			await runWrangler("deploy --dry-run");
			expect(std.err).toBe("");
		});

		it("should reject workflow binding with name exceeding 64 characters", async ({
			expect,
		}) => {
			const longName = "a".repeat(65); // 65 characters
			writeWranglerConfig({
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: longName,
						class_name: "MyWorkflow",
					},
				],
			});

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toMatchInlineSnapshot(`
				"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mProcessing wrangler.toml configuration:[0m

				    - "workflows[0]" binding "name" field is invalid. Workflow names must be 1-64 characters long,
				  start with a letter, number, or underscore, and may only contain letters, numbers, underscores, or
				  hyphens.

				"
			`);
		});

		it.for(["", "   ", "\n\nhello", "#1231231!!!!", "-badName"])(
			"should reject workflow binding with name with invalid characters",
			async function (invalidName, { expect }) {
				writeWranglerConfig({
					workflows: [
						{
							binding: "MY_WORKFLOW",
							name: invalidName,
							class_name: "MyWorkflow",
						},
					],
				});

				await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
				expect(std.err).toContain('binding "name" field is invalid');
			}
		);

		it("should accept workflow binding with name exactly 64 characters", async ({
			expect,
		}) => {
			const maxLengthName = "a".repeat(64); // exactly 64 characters
			writeWorkerSource({ format: "ts" });
			writeWranglerConfig({
				main: "index.ts",
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: maxLengthName,
						class_name: "MyWorkflow",
						script_name: "external-script",
					},
				],
			});

			await runWrangler("deploy --dry-run");
			expect(std.err).toBe("");
		});

		it("should validate required fields for workflow binding", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: [
					{
						binding: "MY_WORKFLOW",
					},
				],
			} as RawConfig);

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain('should have a string "name" field');
			expect(std.err).toContain('should have a string "class_name" field');
		});

		it("should validate optional fields for workflow binding", async ({
			expect,
		}) => {
			writeWorkerSource({ format: "ts" });
			writeWranglerConfig({
				main: "index.ts",
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "external-script",
					},
				],
			});

			await runWrangler("deploy --dry-run");
			expect(std.err).toBe("");
		});

		it("should reject workflow binding with invalid field types", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: [
					{
						binding: 123, // should be string
						name: "my-workflow",
						class_name: "MyWorkflow",
					},
				],
			} as unknown as RawConfig);

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain('should have a string "binding" field');
		});

		it("should reject workflow binding that is not an object", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: ["invalid-workflow-config"],
			} as unknown as RawConfig);

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain('"workflows" bindings should be objects');
		});

		it("should accept workflow binding with valid limits", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"index.js",
				"import { WorkflowEntrypoint } from 'cloudflare:workers';\nexport default {};\nexport class MyWorkflow extends WorkflowEntrypoint {};"
			);
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						limits: { steps: 5000 },
					},
				],
			});

			await runWrangler("deploy --dry-run");
			expect(std.err).toBe("");
		});

		it("should accept workflow binding with empty limits object", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"index.js",
				"import { WorkflowEntrypoint } from 'cloudflare:workers';\nexport default {};\nexport class MyWorkflow extends WorkflowEntrypoint {};"
			);
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						limits: {},
					},
				],
			});

			await runWrangler("deploy --dry-run");
			expect(std.err).toBe("");
		});

		it("should accept workflow binding with limits.steps at boundary value 1", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"index.js",
				"import { WorkflowEntrypoint } from 'cloudflare:workers';\nexport default {};\nexport class MyWorkflow extends WorkflowEntrypoint {};"
			);
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						limits: { steps: 1 },
					},
				],
			});

			await runWrangler("deploy --dry-run");
			expect(std.err).toBe("");
		});

		it("should reject workflow binding with limits.steps of 0", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						limits: { steps: 0 },
					},
				],
			} as RawConfig);

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain(
				'"limits.steps" field must be a positive integer'
			);
		});

		it("should reject workflow binding with non-integer limits.steps", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						limits: { steps: 1.5 },
					},
				],
			} as unknown as RawConfig);

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain(
				'"limits.steps" field must be a positive integer'
			);
		});

		it("should reject workflow binding with negative limits.steps", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						limits: { steps: -1 },
					},
				],
			});

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain(
				'"limits.steps" field must be a positive integer'
			);
		});

		it("should reject workflow binding with non-object limits", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						limits: "invalid",
					},
				],
			} as RawConfig);

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain(
				'should, optionally, have an object "limits" field'
			);
		});

		it("should reject workflow binding with array limits", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						limits: [1, 2, 3],
					},
				],
			} as RawConfig);

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain(
				'should, optionally, have an object "limits" field'
			);
		});

		it("should warn on unexpected fields in workflow binding limits", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"index.ts",
				"import { WorkflowEntrypoint } from 'cloudflare:workers';\nexport default {};\nexport class MyWorkflow extends WorkflowEntrypoint {};"
			);
			writeWranglerConfig({
				main: "index.ts",
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						limits: {
							steps: 10,
							// @ts-expect-error Testing unexpected fields in limits
							unknownProp: "foo",
						},
					},
				],
			});

			await runWrangler("deploy --dry-run");
			expect(std.warn).toContain(
				'Unexpected fields found in workflows[0].limits field: "unknownProp"'
			);
		});

		it("should warn when step limit exceeds production maximum", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"index.js",
				"import { WorkflowEntrypoint } from 'cloudflare:workers';\nexport default {};\nexport class MyWorkflow extends WorkflowEntrypoint {};"
			);
			writeWranglerConfig(
				{
					main: "index.js",
					workflows: [
						{
							binding: "MY_WORKFLOW",
							name: "my-workflow",
							class_name: "MyWorkflow",
							limits: { steps: 30_000 },
						},
					],
				},
				"./wrangler.json"
			);

			await runWrangler("deploy --dry-run --config wrangler.json");
			expect(std.warn).toContain(
				"has a step limit of 30000, which exceeds the production maximum of 25,000"
			);
		});

		it("should not warn when step limit is within production maximum", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"index.js",
				"import { WorkflowEntrypoint } from 'cloudflare:workers';\nexport default {};\nexport class MyWorkflow extends WorkflowEntrypoint {};"
			);
			writeWranglerConfig(
				{
					main: "index.js",
					workflows: [
						{
							binding: "MY_WORKFLOW",
							name: "my-workflow",
							class_name: "MyWorkflow",
							limits: { steps: 25_000 },
						},
					],
				},
				"./wrangler.json"
			);

			await runWrangler("deploy --dry-run --config wrangler.json");
			expect(std.warn).not.toContain("step limit");
		});

		it("should accept workflow binding with valid concurrency", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"index.js",
				"import { WorkflowEntrypoint } from 'cloudflare:workers';\nexport default {};\nexport class MyWorkflow extends WorkflowEntrypoint {};"
			);
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						concurrency: { limit: 10 },
					},
				],
			});

			await runWrangler("deploy --dry-run");
			expect(std.err).toBe("");
		});

		it("should accept workflow binding with empty concurrency object", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"index.js",
				"import { WorkflowEntrypoint } from 'cloudflare:workers';\nexport default {};\nexport class MyWorkflow extends WorkflowEntrypoint {};"
			);
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						concurrency: {},
					},
				],
			});

			await runWrangler("deploy --dry-run");
			expect(std.err).toBe("");
		});

		it("should accept workflow binding with concurrency.limit at boundary value 1", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"index.js",
				"import { WorkflowEntrypoint } from 'cloudflare:workers';\nexport default {};\nexport class MyWorkflow extends WorkflowEntrypoint {};"
			);
			writeWranglerConfig({
				main: "index.js",
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						concurrency: { limit: 1 },
					},
				],
			});

			await runWrangler("deploy --dry-run");
			expect(std.err).toBe("");
		});

		it("should reject workflow binding with concurrency.limit of 0", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						concurrency: { limit: 0 },
					},
				],
			} as RawConfig);

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain(
				'"concurrency.limit" field must be a positive integer'
			);
		});

		it("should reject workflow binding with non-integer concurrency.limit", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						concurrency: { limit: 1.5 },
					},
				],
			} as unknown as RawConfig);

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain(
				'"concurrency.limit" field must be a positive integer'
			);
		});

		it("should reject workflow binding with negative concurrency.limit", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						concurrency: { limit: -1 },
					},
				],
			});

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain(
				'"concurrency.limit" field must be a positive integer'
			);
		});

		it("should reject workflow binding with non-object concurrency", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						concurrency: "invalid",
					},
				],
			} as RawConfig);

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain(
				'should, optionally, have an object "concurrency" field'
			);
		});

		it("should reject workflow binding with array concurrency", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						concurrency: [1, 2, 3],
					},
				],
			} as RawConfig);

			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();
			expect(std.err).toContain(
				'should, optionally, have an object "concurrency" field'
			);
		});

		it("should warn on unexpected fields in workflow binding concurrency", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"index.ts",
				"import { WorkflowEntrypoint } from 'cloudflare:workers';\nexport default {};\nexport class MyWorkflow extends WorkflowEntrypoint {};"
			);
			writeWranglerConfig({
				main: "index.ts",
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "my-workflow",
						class_name: "MyWorkflow",
						concurrency: {
							limit: 10,
							// @ts-expect-error Testing unexpected fields in concurrency
							unknownProp: "foo",
						},
					},
				],
			});

			await runWrangler("deploy --dry-run");
			expect(std.warn).toContain(
				'Unexpected fields found in workflows[0].concurrency field: "unknownProp"'
			);
		});

		it("should reject workflows binding with same name", async ({ expect }) => {
			writeWorkerSource({ format: "ts" });
			writeWranglerConfig({
				main: "index.ts",
				workflows: [
					{
						binding: "MY_WORKFLOW",
						name: "duplicate-workflow-name",
						class_name: "MyWorkflow",
						script_name: "external-script",
					},
					{
						binding: "MY_WORKFLOW_2",
						name: "duplicate-workflow-name",
						class_name: "MyWorkflow2",
						script_name: "external-script-2",
					},
					{
						binding: "MY_WORKFLOW_3",
						name: "valid-workflow-name",
						class_name: "MyWorkflow3",
						script_name: "external-script-3",
					},
					{
						binding: "MY_WORKFLOW_4",
						name: "duplicate-workflow-name-2",
						class_name: "MyWorkflow4",
						script_name: "external-script-4",
					},
					{
						binding: "MY_WORKFLOW_5",
						name: "duplicate-workflow-name-2",
						class_name: "MyWorkflow5",
						script_name: "external-script-5",
					},
				],
			});
			await expect(runWrangler("deploy --dry-run")).rejects.toThrow();

			expect(std.err).toMatchInlineSnapshot(`
				"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mProcessing wrangler.toml configuration:[0m

				    - "workflows" bindings must have unique "name" values; duplicate(s) found:
				  "duplicate-workflow-name", "duplicate-workflow-name-2"

				"
			`);
		});
	});

	// =========================================================================
	// Local commands (--local) — hitting /cdn-cgi/local/explorer/api/workflows/...
	// =========================================================================

	describe("local", () => {
		const LOCAL_PORT = 8787;
		const LOCAL_BASE = `http://localhost:${LOCAL_PORT}/cdn-cgi/local/explorer/api`;

		describe("workflows list --local", () => {
			it("should list workflows from local dev session", async ({ expect }) => {
				writeWranglerConfig();

				msw.use(
					http.get(`${LOCAL_BASE}/workflows`, () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: [
								{
									name: "my-workflow",
									class_name: "MyWorkflow",
									script_name: "my-worker",
								},
							],
							result_info: { count: 1 },
						});
					})
				);

				await runWrangler("workflows list --local");
				expect(std.info).toMatchInlineSnapshot(
					`"Showing 1 workflow from local dev session:"`
				);
			});

			it("should output a deployed-compatible subset as JSON with --json", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.get(`${LOCAL_BASE}/workflows`, () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: [
								{
									name: "my-workflow",
									class_name: "MyWorkflow",
									script_name: "my-worker",
								},
							],
							result_info: { count: 1 },
						});
					})
				);

				await runWrangler("workflows list --local --json");

				expect(JSON.parse(std.out)).toEqual([
					{
						name: "my-workflow",
						class_name: "MyWorkflow",
						script_name: "my-worker",
					},
				]);
			});

			it("should warn when no local workflows exist", async ({ expect }) => {
				writeWranglerConfig();

				msw.use(
					http.get(`${LOCAL_BASE}/workflows`, () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: [],
							result_info: { count: 0 },
						});
					})
				);

				await runWrangler("workflows list --local");
				expect(std.warn).toContain(
					"There are no Workflows in the local dev session"
				);
			});
		});

		describe("workflows describe --local", () => {
			it("should describe a workflow from local dev session", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.get(`${LOCAL_BASE}/workflows/:workflowName`, ({ params }) => {
						expect(params.workflowName).toEqual("my-workflow");
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: {
								name: "my-workflow",
								class_name: "MyWorkflow",
								script_name: "my-worker",
								instances: {
									complete: 2,
									errored: 1,
									paused: 0,
									queued: 0,
									running: 0,
									terminated: 0,
									waiting: 0,
									waitingForPause: 0,
								},
							},
						});
					})
				);

				await runWrangler("workflows describe my-workflow --local");
				// logRaw writes to process.stdout directly, not captured by std.out
				// Verify the command completes successfully without error
				expect(std.err).toBe("");
			});

			it("should output a deployed-compatible subset as JSON with --json", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.get(`${LOCAL_BASE}/workflows/:workflowName`, () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: {
								name: "my-workflow",
								class_name: "MyWorkflow",
								script_name: "my-worker",
								instances: { complete: 2, errored: 1 },
							},
						});
					})
				);

				await runWrangler("workflows describe my-workflow --local --json");

				expect(JSON.parse(std.out)).toEqual({
					name: "my-workflow",
					script_name: "my-worker",
					class_name: "MyWorkflow",
					instances: { complete: 2, errored: 1 },
				});
			});
		});

		describe("workflows trigger --local", () => {
			it("should trigger a workflow in local dev session", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.post(
						`${LOCAL_BASE}/workflows/:workflowName/instances`,
						async ({ params, request }) => {
							expect(params.workflowName).toEqual("my-workflow");
							const body = (await request.json()) as Record<string, unknown>;
							expect(body.params).toEqual({ foo: "bar" });
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: { id: "local-instance-123" },
							});
						}
					)
				);

				await runWrangler(
					`workflows trigger my-workflow '{"foo":"bar"}' --local`
				);
				expect(std.info).toMatchInlineSnapshot(
					`"🚀 Workflow instance "local-instance-123" has been triggered successfully"`
				);
			});

			it("should trigger without params in local dev session", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.post(`${LOCAL_BASE}/workflows/:workflowName/instances`, () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: { id: "local-instance-456" },
						});
					})
				);

				await runWrangler("workflows trigger my-workflow --local");
				expect(std.info).toMatchInlineSnapshot(
					`"🚀 Workflow instance "local-instance-456" has been triggered successfully"`
				);
			});
		});

		describe("workflows delete --local", () => {
			it("should delete a workflow in local dev session", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.delete(`${LOCAL_BASE}/workflows/:workflowName`, ({ params }) => {
						expect(params.workflowName).toEqual("my-workflow");
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: { status: "ok", success: true },
						});
					})
				);

				await runWrangler("workflows delete my-workflow --local");
				expect(std.out).toContain(
					'Workflow "my-workflow" instances removed successfully from local dev session.'
				);
			});

			it("should output the local API response as JSON", async ({ expect }) => {
				writeWranglerConfig();
				const response = { status: "ok", success: true };

				msw.use(
					http.delete(`${LOCAL_BASE}/workflows/:workflowName`, () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: response,
						});
					})
				);

				await runWrangler("workflows delete my-workflow --local --json");

				expect(JSON.parse(std.out)).toEqual(response);
			});
		});

		describe("workflows instances list --local", () => {
			it("should list instances from local dev session", async ({ expect }) => {
				writeWranglerConfig();

				msw.use(
					http.get(
						`${LOCAL_BASE}/workflows/:workflowName/instances`,
						({ params }) => {
							expect(params.workflowName).toEqual("my-workflow");
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: [
									{
										id: "instance-1",
										status: "running",
										created_on: mockCreateDate.toISOString(),
									},
									{
										id: "instance-2",
										status: "complete",
										created_on: mockCreateDate.toISOString(),
									},
								],
								result_info: {
									page: 1,
									per_page: 25,
									total_count: 2,
									total_pages: 1,
								},
							});
						}
					)
				);

				await runWrangler("workflows instances list my-workflow --local");
				expect(std.info).toMatchInlineSnapshot(
					`"Showing 2 instances from page 1:"`
				);
			});

			it("should output a deployed-compatible subset as JSON with --json", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.get(`${LOCAL_BASE}/workflows/:workflowName/instances`, () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: [
								{
									id: "instance-1",
									status: "running",
									created_on: mockCreateDate.toISOString(),
								},
							],
							result_info: { page: 1, per_page: 25 },
						});
					})
				);

				await runWrangler(
					"workflows instances list my-workflow --local --json"
				);

				expect(JSON.parse(std.out)).toEqual([
					{
						id: "instance-1",
						status: "running",
						created_on: mockCreateDate.toISOString(),
					},
				]);
			});

			it("should warn when no local instances exist", async ({ expect }) => {
				writeWranglerConfig();

				msw.use(
					http.get(`${LOCAL_BASE}/workflows/:workflowName/instances`, () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: [],
							result_info: {
								page: 1,
								per_page: 25,
								total_count: 0,
								total_pages: 0,
							},
						});
					})
				);

				await runWrangler("workflows instances list my-workflow --local");
				expect(std.warn).toContain(
					'There are no instances in workflow "my-workflow"'
				);
			});

			it("sends the same normalised date bounds as the remote path", async ({
				expect,
			}) => {
				writeWranglerConfig();

				let searchParams: URLSearchParams | undefined;
				msw.use(
					http.get(
						`${LOCAL_BASE}/workflows/:workflowName/instances`,
						({ request }) => {
							searchParams = new URL(request.url).searchParams;
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: [],
								result_info: {
									page: 1,
									per_page: 25,
									total_count: 0,
									total_pages: 0,
								},
							});
						}
					)
				);

				await runWrangler(
					"workflows instances list my-workflow --local --date-start 2026-01-01 --date-end 2026-01-31"
				);

				expect(searchParams?.get("date_start")).toEqual(
					"2026-01-01T00:00:00.000Z"
				);
				expect(searchParams?.get("date_end")).toEqual(
					"2026-01-31T23:59:59.999Z"
				);
			});
		});

		describe("workflows instances describe --local", () => {
			it("should describe an instance from local dev session", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.get(
						`${LOCAL_BASE}/workflows/:workflowName/instances/:instanceId`,
						({ params }) => {
							expect(params.workflowName).toEqual("my-workflow");
							expect(params.instanceId).toEqual("instance-123");
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: {
									status: "complete",
									params: { input: "data" },
									queued: mockQueuedDate.toISOString(),
									start: mockStartDate.toISOString(),
									end: mockEndDate.toISOString(),
									output: "done",
									error: null,
									steps: [
										{
											name: "step1",
											start: mockStartDate.toISOString(),
											end: mockEndDate.toISOString(),
											success: true,
											type: "step",
											output: "result",
											config: {
												retries: {
													limit: 3,
													delay: 1000,
													backoff: "constant",
												},
												timeout: 30000,
											},
											attempts: [
												{
													start: mockStartDate.toISOString(),
													end: mockEndDate.toISOString(),
													success: true,
													error: null,
												},
											],
										},
									],
									step_count: 1,
									versionId: "version-abc",
									success: true,
									trigger: { source: "api" },
								},
							});
						}
					)
				);

				await runWrangler(
					"workflows instances describe my-workflow instance-123 --local"
				);
				// Step details go through logger.log → std.out
				expect(std.out).toContain("step1");
				expect(std.out).toContain("Step");
			});
		});

		describe("workflows instances pause --local", () => {
			it("should pause an instance in local dev session", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.patch(
						`${LOCAL_BASE}/workflows/:workflowName/instances/:instanceId/status`,
						async ({ params, request }) => {
							expect(params.workflowName).toEqual("my-workflow");
							expect(params.instanceId).toEqual("instance-123");
							const body = (await request.json()) as Record<string, unknown>;
							expect(body.status).toEqual("pause");
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: {
									status: "waitingForPause",
									timestamp: "2026-01-01T00:00:00.000Z",
								},
							});
						}
					)
				);

				await runWrangler(
					"workflows instances pause my-workflow instance-123 --local"
				);
				expect(std.info).toMatchInlineSnapshot(
					`"⏸️ The instance "instance-123" from my-workflow was paused successfully"`
				);
			});
		});

		describe("workflows instances resume --local", () => {
			it("should resume an instance in local dev session", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.patch(
						`${LOCAL_BASE}/workflows/:workflowName/instances/:instanceId/status`,
						async ({ params, request }) => {
							expect(params.workflowName).toEqual("my-workflow");
							expect(params.instanceId).toEqual("instance-123");
							const body = (await request.json()) as Record<string, unknown>;
							expect(body.status).toEqual("resume");
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: {
									status: "queued",
									timestamp: "2026-01-01T00:00:00.000Z",
								},
							});
						}
					)
				);

				await runWrangler(
					"workflows instances resume my-workflow instance-123 --local"
				);
				expect(std.info).toMatchInlineSnapshot(
					`"🔄 The instance "instance-123" from my-workflow was resumed successfully"`
				);
			});
		});

		describe("workflows instances terminate --local", () => {
			it("should terminate an instance in local dev session", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.patch(
						`${LOCAL_BASE}/workflows/:workflowName/instances/:instanceId/status`,
						async ({ params, request }) => {
							expect(params.workflowName).toEqual("my-workflow");
							expect(params.instanceId).toEqual("instance-123");
							expect(await request.json()).toEqual({
								status: "terminate",
							});
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: {
									status: "terminated",
									timestamp: "2026-01-01T00:00:00.000Z",
								},
							});
						}
					)
				);

				await runWrangler(
					"workflows instances terminate my-workflow instance-123 --local"
				);
				expect(std.info).toMatchInlineSnapshot(
					`"🥷 The instance "instance-123" from my-workflow was terminated successfully"`
				);
			});

			it("should pass rollback in local dev session", async ({ expect }) => {
				writeWranglerConfig();

				msw.use(
					http.patch(
						`${LOCAL_BASE}/workflows/:workflowName/instances/:instanceId/status`,
						async ({ params, request }) => {
							expect(params.workflowName).toEqual("my-workflow");
							expect(params.instanceId).toEqual("instance-123");
							expect(await request.json()).toEqual({
								status: "terminate",
								rollback: true,
							});
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: {
									status: "terminated",
									timestamp: "2026-01-01T00:00:00.000Z",
								},
							});
						}
					)
				);

				await runWrangler(
					"workflows instances terminate my-workflow instance-123 --local --rollback"
				);
				expect(std.info).toMatchInlineSnapshot(
					`"🥷 The instance "instance-123" from my-workflow was terminated successfully"`
				);
			});
		});

		describe("workflows instances delete --local", () => {
			it("should resolve latest once before local deletion", async ({
				expect,
			}) => {
				writeWranglerConfig();
				let listRequests = 0;
				const ids = ["newest-instance", "newest-instance", "explicit-instance"];
				msw.use(
					http.get(`${LOCAL_BASE}/workflows/:workflowName/instances`, () => {
						listRequests++;
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: [
								{
									id: "newest-instance",
									created_on: "2024-06-01T00:00:00Z",
								},
							],
						});
					}),
					http.post(
						`${LOCAL_BASE}/workflows/:workflowName/instances/batch/delete`,
						async ({ request }) => {
							expect(await request.json()).toEqual({ instances: ids });
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: {
									deleted: ids.map((id) => ({ id })),
									errors: [],
								},
							});
						}
					)
				);

				await runWrangler(
					"workflows instances delete my-workflow latest latest explicit-instance --local"
				);
				expect(listRequests).toBe(1);
				expect(std.info).toContain(
					'"newest-instance", "newest-instance", "explicit-instance"'
				);
			});
		});

		describe("workflows instances restart --local", () => {
			it("should restart an instance in local dev session", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.patch(
						`${LOCAL_BASE}/workflows/:workflowName/instances/:instanceId/status`,
						async ({ params, request }) => {
							expect(params.workflowName).toEqual("my-workflow");
							expect(params.instanceId).toEqual("instance-123");
							const body = (await request.json()) as Record<string, unknown>;
							expect(body.status).toEqual("restart");
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: {
									status: "queued",
									timestamp: "2026-01-01T00:00:00.000Z",
								},
							});
						}
					)
				);

				await runWrangler(
					"workflows instances restart my-workflow instance-123 --local"
				);
				expect(std.info).toMatchInlineSnapshot(
					`"🥷 The instance "instance-123" from my-workflow was restarted successfully"`
				);
			});

			it("should restart an instance from a specific step in local dev session", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.patch(
						`${LOCAL_BASE}/workflows/:workflowName/instances/:instanceId/status`,
						async ({ params, request }) => {
							expect(params.workflowName).toEqual("my-workflow");
							expect(params.instanceId).toEqual("instance-123");
							const body = (await request.json()) as Record<string, unknown>;
							expect(body).toEqual({
								status: "restart",
								from: {
									name: "checkpoint",
									type: "waitForEvent",
								},
							});
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: {
									status: "queued",
									timestamp: "2026-01-01T00:00:00.000Z",
								},
							});
						}
					)
				);

				await runWrangler(
					"workflows instances restart my-workflow instance-123 --local --from-step-name checkpoint --from-step-type waitForEvent"
				);
				expect(std.info).toMatchInlineSnapshot(
					`"🥷 The instance "instance-123" from my-workflow was restarted successfully"`
				);
			});
		});

		describe("workflows instances send-event --local", () => {
			it("should send an event to an instance in local dev session", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.post(
						`${LOCAL_BASE}/workflows/:workflowName/instances/:instanceId/events/:eventType`,
						async ({ params, request }) => {
							expect(params.workflowName).toEqual("my-workflow");
							expect(params.instanceId).toEqual("instance-123");
							expect(params.eventType).toEqual("my-event");
							const body = (await request.json()) as Record<string, unknown>;
							expect(body).toEqual({ key: "value" });
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: { success: true },
							});
						}
					)
				);

				await runWrangler(
					`workflows instances send-event my-workflow instance-123 --type my-event --payload '{"key":"value"}' --local`
				);
				expect(std.info).toMatchInlineSnapshot(
					`"📤 The event with type "my-event" and payload "{"key":"value"}" was sent to the instance "instance-123" from my-workflow"`
				);
			});

			it("should send an event without payload in local dev session", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.post(
						`${LOCAL_BASE}/workflows/:workflowName/instances/:instanceId/events/:eventType`,
						({ params }) => {
							expect(params.workflowName).toEqual("my-workflow");
							expect(params.instanceId).toEqual("instance-123");
							expect(params.eventType).toEqual("my-event");
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: { success: true },
							});
						}
					)
				);

				await runWrangler(
					"workflows instances send-event my-workflow instance-123 --type my-event --local"
				);
				expect(std.info).toMatchInlineSnapshot(
					`"📤 The event with type "my-event" was sent to the instance "instance-123" from my-workflow"`
				);
			});

			it("should output the local API response as JSON", async ({ expect }) => {
				writeWranglerConfig();
				const response = { accepted: true };

				msw.use(
					http.post(
						`${LOCAL_BASE}/workflows/:workflowName/instances/:instanceId/events/:eventType`,
						() => {
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: response,
							});
						}
					)
				);

				await runWrangler(
					"workflows instances send-event my-workflow instance-123 --type my-event --local --json"
				);

				expect(JSON.parse(std.out)).toEqual(response);
			});
		});

		describe("latest instance resolution --local", () => {
			it("should resolve 'latest' to the most recent instance", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.get(`${LOCAL_BASE}/workflows/:workflowName/instances`, () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: [
								{
									id: "older-instance",
									status: "complete",
									created_on: "2024-01-01T00:00:00Z",
								},
								{
									id: "newest-instance",
									status: "running",
									created_on: "2024-06-01T00:00:00Z",
								},
							],
							result_info: {
								page: 1,
								per_page: 25,
								total_count: 2,
								total_pages: 1,
							},
						});
					}),
					http.patch(
						`${LOCAL_BASE}/workflows/:workflowName/instances/:instanceId/status`,
						({ params }) => {
							expect(params.instanceId).toEqual("newest-instance");
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: {
									status: "waitingForPause",
									timestamp: "2026-01-01T00:00:00.000Z",
								},
							});
						}
					)
				);

				await runWrangler(
					"workflows instances pause my-workflow latest --local"
				);
				expect(std.info).toContain("newest-instance");
			});

			it("should output the local API response without a latest notice", async ({
				expect,
			}) => {
				writeWranglerConfig();

				msw.use(
					http.get(`${LOCAL_BASE}/workflows/:workflowName/instances`, () => {
						return HttpResponse.json({
							success: true,
							errors: [],
							messages: [],
							result: [
								{
									id: "newest-instance",
									status: "running",
									created_on: "2024-06-01T00:00:00Z",
								},
							],
							result_info: { page: 1, per_page: 25 },
						});
					}),
					http.patch(
						`${LOCAL_BASE}/workflows/:workflowName/instances/:instanceId/status`,
						() => {
							return HttpResponse.json({
								success: true,
								errors: [],
								messages: [],
								result: {
									status: "waitingForPause",
									timestamp: "2026-01-01T00:00:00.000Z",
								},
							});
						}
					)
				);

				await runWrangler(
					"workflows instances pause my-workflow latest --local --json"
				);

				expect(std.info).toMatchInlineSnapshot(`""`);
				expect(JSON.parse(std.out)).toEqual({
					status: "waitingForPause",
					timestamp: "2026-01-01T00:00:00.000Z",
				});
			});
		});
	});
});
