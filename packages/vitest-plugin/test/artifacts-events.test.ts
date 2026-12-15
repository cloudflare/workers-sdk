import dedent from "ts-dedent";
import { test, vitestConfig } from "./helpers";

test("Workers Vitest starts Workflows from native Artifacts event triggers", async ({
	expect,
	seed,
	vitestRun,
}) => {
	await seed({
		"vitest.config.mts": vitestConfig({ config: true }),
		"cloudflare.config.ts": dedent`
			export default { worker: {
				name: "artifacts-test-worker", entrypoint: "./index.ts",
				compatibilityDate: "2026-09-03",
				env: {
					REPOS: { type: "artifacts", namespace: "examples" },
					EVENTS: { type: "kv" },
				},
				exports: { OnEvent: { type: "workflow", name: "on-event", events: [{
					type: "cf.artifacts.repo.created", filter: { namespace: "examples" },
				}] } },
			} };
		`,
		"index.ts": dedent`
			import { WorkflowEntrypoint } from "cloudflare:workers";
			export class OnEvent extends WorkflowEntrypoint {
				async run(event, step) {
					await step.do("record", async () => {
						await this.env.EVENTS.put("event", JSON.stringify(event.payload));
						return "recorded";
					});
				}
			}
			export default { fetch() { return new Response("ok"); } };
		`,
		"index.test.ts": dedent`
			import { env } from "cloudflare:test";
			import { it, vi } from "vitest";
			it("delivers a repository event to the configured Workflow", async ({ expect }) => {
				await env.REPOS.create("demo");
				await vi.waitFor(async () => {
					expect(await env.EVENTS.get("event", "json")).toMatchObject({
						type: "cf.artifacts.repo.created",
						source: { namespace: "examples", repoName: "demo" },
					});
				}, { timeout: 5000 });
			});
		`,
	});
	const result = await vitestRun();
	await expect(result.exitCode, result.stderr).resolves.toBe(0);
});

test("Workers Vitest notes event types from a Wrangler config that it cannot simulate", async ({
	expect,
	seed,
	vitestRun,
}) => {
	await seed({
		"vitest.config.mts": vitestConfig({
			wrangler: { configPath: "./wrangler.jsonc" },
		}),
		"wrangler.jsonc": JSON.stringify({
			name: "artifacts-test-worker",
			main: "./index.ts",
			compatibility_date: "2026-09-03",
			artifacts: [{ binding: "REPOS", namespace: "examples", remote: false }],
			kv_namespaces: [{ binding: "EVENTS", id: "events" }],
			exports: { OnEvent: { type: "workflow", name: "on-event" } },
			triggers: {
				events: [
					{
						type: "cf.artifacts.repo.created",
						filter: { namespace: "examples" },
						targets: [{ type: "workflow", workflow_name: "on-event" }],
					},
					{
						type: "example.widget.created",
						filter: { widget_id: "w-1" },
						targets: [{ type: "workflow", workflow_name: "on-event" }],
					},
				],
			},
		}),
		"index.ts": dedent`
			import { WorkflowEntrypoint } from "cloudflare:workers";
			export class OnEvent extends WorkflowEntrypoint {
				async run(event, step) {
					await step.do("record", async () => {
						await this.env.EVENTS.put("event", JSON.stringify(event.payload));
						return "recorded";
					});
				}
			}
			export default { fetch() { return new Response("ok"); } };
		`,
		"index.test.ts": dedent`
			import { env } from "cloudflare:test";
			import { it, vi } from "vitest";
			it("still delivers a repository event to the configured Workflow", async ({ expect }) => {
				await env.REPOS.create("demo");
				await vi.waitFor(async () => {
					expect(await env.EVENTS.get("event", "json")).toMatchObject({
						type: "cf.artifacts.repo.created",
					});
				}, { timeout: 5000 });
			});
		`,
	});
	const result = await vitestRun();
	await expect(result.exitCode, result.stderr).resolves.toBe(0);
	const output = result.stdout + result.stderr;
	expect(
		output.match(/will not receive events of type "example\.widget\.created"/g)
	).toHaveLength(1);
});
