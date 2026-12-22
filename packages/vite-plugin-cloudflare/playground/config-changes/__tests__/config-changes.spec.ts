import * as path from "node:path";
import { describe, test, vi } from "vitest";
import {
	getTextResponse,
	isBuild,
	mockFileChange,
	serverLogs,
	WAIT_FOR_OPTIONS,
} from "../../__test-utils__";

describe("config-changes", () => {
	test.runIf(!isBuild)(
		"successfully updates when a var is updated in the Worker config",
		async ({ expect }) => {
			await vi.waitFor(
				async () =>
					expect(await getTextResponse()).toContain(
						'The value of MY_VAR is "one"'
					),
				WAIT_FOR_OPTIONS
			);

			mockFileChange(path.join(__dirname, "../wrangler.json"), (content) =>
				JSON.stringify({
					...JSON.parse(content),
					vars: {
						MY_VAR: "two",
					},
				})
			);

			await vi.waitFor(
				async () =>
					expect(await getTextResponse()).toContain(
						'The value of MY_VAR is "two"'
					),
				WAIT_FOR_OPTIONS
			);
		}
	);

	test.runIf(!isBuild)(
		"reports errors in updates to the Worker config",
		async ({ expect }) => {
			await vi.waitFor(
				async () =>
					expect(await getTextResponse()).toContain(
						'The value of MY_VAR is "one"'
					),
				WAIT_FOR_OPTIONS
			);

			mockFileChange(path.join(__dirname, "../wrangler.json"), (content) =>
				JSON.stringify({
					...JSON.parse(content),
					main: "./src/non-existing-file.ts",
					vars: {
						MY_VAR: "two",
					},
				})
			);

			await vi.waitFor(async () => {
				expect(serverLogs.errors.join()).toMatch(
					/.*The provided Wrangler config main field .+? doesn't point to an existing file.*/
				);
				expect(await getTextResponse()).toContain(
					'The value of MY_VAR is "one"'
				);
			}, WAIT_FOR_OPTIONS);
		}
	);

	test.runIf(!isBuild)(
		"applies further Worker config changes after a broken config update",
		async ({ expect }) => {
			await vi.waitFor(
				async () =>
					expect(await getTextResponse()).toContain(
						'The value of MY_VAR is "one"'
					),
				WAIT_FOR_OPTIONS
			);

			mockFileChange(path.join(__dirname, "../wrangler.json"), (content) =>
				JSON.stringify({
					...JSON.parse(content),
					main: "./src/missing-after-broken-update.ts",
				})
			);

			await vi.waitFor(
				() =>
					expect(serverLogs.errors.join()).toContain(
						"missing-after-broken-update"
					),
				WAIT_FOR_OPTIONS
			);

			// The restart triggered by the broken config fails and keeps the
			// current server running. A subsequent config change must still be
			// picked up.
			mockFileChange(path.join(__dirname, "../wrangler.json"), (content) =>
				JSON.stringify({
					...JSON.parse(content),
					main: "./src/index.ts",
					vars: {
						MY_VAR: "three",
					},
				})
			);

			await vi.waitFor(
				async () =>
					expect(await getTextResponse()).toContain(
						'The value of MY_VAR is "three"'
					),
				WAIT_FOR_OPTIONS
			);
		}
	);

	test.runIf(!isBuild)(
		"keeps running when a Durable Object is added to the Worker config before its class",
		async ({ expect }) => {
			await vi.waitFor(
				async () =>
					expect(await getTextResponse()).toContain(
						'The value of MY_VAR is "one"'
					),
				WAIT_FOR_OPTIONS
			);

			mockFileChange(path.join(__dirname, "../wrangler.json"), (content) =>
				JSON.stringify({
					...JSON.parse(content),
					durable_objects: {
						bindings: [{ name: "COUNTER", class_name: "Counter" }],
					},
					migrations: [{ tag: "v1", new_sqlite_classes: ["Counter"] }],
					vars: {
						MY_VAR: "two",
					},
				})
			);

			// The Worker doesn't export `Counter` yet but keeps responding
			await vi.waitFor(
				async () =>
					expect(await getTextResponse()).toContain(
						'The value of MY_VAR is "two"'
					),
				WAIT_FOR_OPTIONS
			);

			mockFileChange(path.join(__dirname, "../src/index.ts"), (content) =>
				`import { DurableObject } from "cloudflare:workers";\n${content}`
					.replace(
						"return new Response(\n",
						'return new Response(\n\t\t\t(await env.COUNTER.get(env.COUNTER.idFromName("a")).count()) +\n'
					)
					.concat(
						'export class Counter extends DurableObject {\n\tcount() {\n\t\treturn "The count is 1. ";\n\t}\n}\n'
					)
			);

			await vi.waitFor(
				async () =>
					expect(await getTextResponse()).toContain("The count is 1."),
				WAIT_FOR_OPTIONS
			);
		}
	);

	test.runIf(!isBuild)(
		"keeps running when a Workflow is added to the Worker config before its class",
		async ({ expect }) => {
			await vi.waitFor(
				async () =>
					expect(await getTextResponse()).toContain(
						'The value of MY_VAR is "one"'
					),
				WAIT_FOR_OPTIONS
			);

			mockFileChange(path.join(__dirname, "../wrangler.json"), (content) =>
				JSON.stringify({
					...JSON.parse(content),
					workflows: [{ name: "flow", binding: "FLOW", class_name: "Flow" }],
					vars: {
						MY_VAR: "two",
					},
				})
			);

			// The Worker doesn't export `Flow` yet but keeps responding
			await vi.waitFor(
				async () =>
					expect(await getTextResponse()).toContain(
						'The value of MY_VAR is "two"'
					),
				WAIT_FOR_OPTIONS
			);

			mockFileChange(path.join(__dirname, "../src/index.ts"), (content) =>
				`import { WorkflowEntrypoint } from "cloudflare:workers";\n${content}`
					.replace(
						"return new Response(\n",
						'const instance = await env.FLOW.create();\n\t\tlet status = await instance.status();\n\t\twhile (status.status !== "complete" && status.status !== "errored") {\n\t\t\tawait scheduler.wait(50);\n\t\t\tstatus = await instance.status();\n\t\t}\n\t\treturn new Response(\n\t\t\t(status.output ?? status.error.message) +\n'
					)
					.concat(
						'export class Flow extends WorkflowEntrypoint {\n\tasync run() {\n\t\treturn "The Workflow ran. ";\n\t}\n}\n'
					)
			);

			await vi.waitFor(
				async () =>
					expect(await getTextResponse()).toContain("The Workflow ran."),
				WAIT_FOR_OPTIONS
			);
		}
	);
});
