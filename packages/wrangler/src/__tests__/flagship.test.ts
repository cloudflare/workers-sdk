import fs from "node:fs/promises";
import nodePath from "node:path";
import { getRegistryPath, UserError } from "@cloudflare/workers-utils";
import {
	readWranglerConfig,
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { readConfig } from "../config";
import { getLocalPersistencePath } from "../dev/get-local-persistence-path";
import { getDefaultPersistRoot } from "../dev/miniflare";
import { usingLocalFlagshipAPI } from "../flagship/store";
import { mockAccountId, mockApiToken } from "./helpers/mock-account-id";
import { mockConsoleMethods } from "./helpers/mock-console";
import { clearDialogs, mockConfirm } from "./helpers/mock-dialogs";
import { useMockIsTTY } from "./helpers/mock-istty";
import { createFetchResult, msw } from "./helpers/msw";
import { runWrangler } from "./helpers/run-wrangler";

type JsonResponseBody = Parameters<typeof HttpResponse.json>[0];

function mockGet(
	path: string,
	result: unknown,
	resultInfo?: Record<string, unknown>
) {
	msw.use(
		http.get(
			`*/accounts/:accountId/flagship/${path}`,
			() =>
				HttpResponse.json(createFetchResult(result, true, [], [], resultInfo)),
			{ once: true }
		)
	);
}

function mockPaged(
	path: string,
	pages: Array<{ items: unknown[]; cursor: string | null }>
) {
	msw.use(
		http.get(`*/accounts/:accountId/flagship/${path}`, ({ request }) => {
			const cursor = new URL(request.url).searchParams.get("cursor");
			const index = cursor
				? pages.findIndex((page, i) => i > 0 && pages[i - 1].cursor === cursor)
				: 0;
			const page = pages[index] ?? pages[pages.length - 1];
			return HttpResponse.json(
				createFetchResult(page.items, true, [], [], {
					count: page.items.length,
					cursor: page.cursor,
				})
			);
		})
	);
}

function mockRawGet(path: string, result: JsonResponseBody) {
	msw.use(
		http.get(
			`*/accounts/:accountId/flagship/${path}`,
			() => HttpResponse.json(result),
			{ once: true }
		)
	);
}

function captureBody(
	method: "post" | "put" | "delete",
	path: string,
	result: unknown
): Promise<unknown> {
	return new Promise((resolve) => {
		msw.use(
			http[method](
				`*/accounts/:accountId/flagship/${path}`,
				async ({ request }) => {
					resolve(request.body ? await request.json().catch(() => null) : null);
					return HttpResponse.json(createFetchResult(result, true));
				},
				{ once: true }
			)
		);
	});
}

function captureContentType(
	method: "post" | "put",
	path: string,
	result: unknown
): Promise<string | null> {
	return new Promise((resolve) => {
		msw.use(
			http[method](
				`*/accounts/:accountId/flagship/${path}`,
				({ request }) => {
					resolve(request.headers.get("content-type"));
					return HttpResponse.json(createFetchResult(result, true));
				},
				{ once: true }
			)
		);
	});
}

describe("flagship", () => {
	mockAccountId();
	mockApiToken();
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();
	const std = mockConsoleMethods();
	async function readLocalState() {
		return usingLocalFlagshipAPI(
			undefined,
			readConfig({}),
			"app-1",
			async (admin) => ({
				accountTag: await admin.getAccountTag(),
				flags: await admin.listFlags(),
			})
		);
	}

	beforeEach(() => setIsTTY(true));
	afterEach(() => clearDialogs());

	describe("apps", () => {
		it("creates an app", async ({ expect }) => {
			const body = captureBody("post", "apps", {
				id: "app-1",
				name: "checkout",
			});
			await runWrangler("flagship apps create checkout");
			await expect(body).resolves.toEqual({ name: "checkout" });
			expect(std.out).toContain("Created Flagship app");
			expect(std.out).toContain("checkout");
			expect(std.out).toContain("app-1");
			expect(std.out).toContain("To access your new Flagship");
		});

		it("sends a JSON content-type so the API parses the body", async ({
			expect,
		}) => {
			const contentType = captureContentType("post", "apps", {
				id: "app-1",
				name: "checkout",
			});
			await runWrangler("flagship apps create checkout");
			await expect(contentType).resolves.toContain("application/json");
		});

		it("adds a created app to wrangler.jsonc when given a binding", async ({
			expect,
		}) => {
			writeWranglerConfig({}, "./wrangler.jsonc");
			const body = captureBody("post", "apps", {
				id: "app-1",
				name: "checkout",
				created_at: "2026-01-01",
				updated_at: "2026-01-02",
				updated_by: "dev@cloudflare.com",
			});
			await runWrangler("flagship apps create checkout --binding FLAGS");
			await expect(body).resolves.toEqual({ name: "checkout" });
			expect(readWranglerConfig("./wrangler.jsonc")).toMatchObject({
				flagship: [{ binding: "FLAGS", app_id: "app-1" }],
			});
		});

		it("does not update config when creating an app with --json", async ({
			expect,
		}) => {
			writeWranglerConfig({}, "./wrangler.jsonc");
			msw.use(
				http.post("*/accounts/:accountId/flagship/apps", () =>
					HttpResponse.json(
						createFetchResult({ id: "app-1", name: "checkout" }, true)
					)
				)
			);
			await runWrangler("flagship apps create checkout --binding FLAGS --json");
			expect(JSON.parse(std.out)).toEqual({ id: "app-1", name: "checkout" });
			expect(readWranglerConfig("./wrangler.jsonc")).not.toHaveProperty(
				"flagship"
			);
		});

		it("lists apps", async ({ expect }) => {
			mockGet("apps", [
				{
					id: "app-1",
					name: "checkout",
					created_at: "2026-01-01",
					updated_at: "2026-01-02",
					updated_by: "dev@cloudflare.com",
				},
			]);
			await runWrangler("flagship apps list");
			expect(std.out).toContain("app-1");
			expect(std.out).toContain("checkout");
		});

		it("follows app list cursors", async ({ expect }) => {
			mockPaged("apps", [
				{
					items: [
						{
							id: "app-1",
							name: "checkout",
							created_at: "2026-01-01",
							updated_at: "2026-01-02",
							updated_by: "dev@cloudflare.com",
						},
					],
					cursor: "page-2",
				},
				{
					items: [
						{
							id: "app-2",
							name: "experiments",
							created_at: "2026-01-01",
							updated_at: "2026-01-03",
							updated_by: "dev@cloudflare.com",
						},
					],
					cursor: null,
				},
			]);
			await runWrangler("flagship apps list");
			expect(std.out).toContain("app-1");
			expect(std.out).toContain("app-2");
		});

		it("updates an app", async ({ expect }) => {
			const body = captureBody("put", "apps/app-1", {
				id: "app-1",
				name: "renamed",
			});
			await runWrangler("flagship apps update app-1 --name renamed");
			await expect(body).resolves.toEqual({ name: "renamed" });
			expect(std.out).toContain("Updated Flagship app");
			expect(std.out).toContain("renamed");
		});

		it("deletes an app with confirmation", async ({ expect }) => {
			mockConfirm({
				text: "Are you sure you want to delete the Flagship app 'app-1'? This also deletes all of its flags.",
				result: true,
			});
			const body = captureBody("delete", "apps/app-1", { id: "app-1" });
			await runWrangler("flagship apps delete app-1");
			await expect(body).resolves.toBeNull();
			expect(std.out).toContain("Deleted Flagship app 'app-1'");
		});

		it("deletes an app with --json (skips prompt, outputs result)", async ({
			expect,
		}) => {
			msw.use(
				http.delete(
					"*/accounts/:accountId/flagship/apps/app-1",
					() => HttpResponse.json(createFetchResult({ id: "app-1" }, true)),
					{ once: true }
				)
			);
			await runWrangler("flagship apps delete app-1 --force --json");
			expect(JSON.parse(std.out)).toEqual({ id: "app-1" });
		});

		it("deletes multiple apps", async ({ expect }) => {
			const deleted: string[] = [];
			msw.use(
				http.delete(
					"*/accounts/:accountId/flagship/apps/:appId",
					({ params }) => {
						const appId = String(params.appId);
						deleted.push(appId);
						return HttpResponse.json(createFetchResult({ id: appId }, true));
					}
				)
			);
			await runWrangler("flagship apps delete app-1 app-2 --force --json");
			expect(deleted).toEqual(["app-1", "app-2"]);
			expect(JSON.parse(std.out)).toEqual([{ id: "app-1" }, { id: "app-2" }]);
		});
	});

	describe("flags", () => {
		it("creates a boolean flag with a targeting rule", async ({ expect }) => {
			const body = captureBody("post", "apps/app-1/flags", {
				key: "new-ui",
				type: "boolean",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			});
			await runWrangler(
				`flagship flags create app-1 new-ui --variation on=true --variation off=false --default-variation off --rule "priority=1; serve=on; when=plan equals pro AND country in [US,CA]; rollout=30%@user_id"`
			);
			await expect(body).resolves.toEqual({
				key: "new-ui",
				description: undefined,
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [
					{
						priority: 1,
						serve_variation: "on",
						conditions: [
							{ attribute: "plan", operator: "equals", value: "pro" },
							{ attribute: "country", operator: "in", value: ["US", "CA"] },
						],
						rollout: { percentage: 30, attribute: "user_id" },
					},
				],
			});
			expect(std.out).toContain("Created flag");
			expect(std.out).toContain("new-ui");
		});

		it("accepts a rule provided as JSON", async ({ expect }) => {
			const body = captureBody("post", "apps/app-1/flags", { key: "f" });
			await runWrangler(
				`flagship flags create app-1 f --variation on=true --variation off=false --default-variation off --rule-json '{"priority":1,"serve_variation":"on","conditions":[{"logical_operator":"OR","clauses":[{"attribute":"beta","operator":"equals","value":true}]}]}'`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						priority: 1,
						serve_variation: "on",
						conditions: [
							{
								logical_operator: "OR",
								clauses: [
									{ attribute: "beta", operator: "equals", value: true },
								],
							},
						],
					},
				],
			});
		});

		it("preserves condition values that contain the operator name", async ({
			expect,
		}) => {
			const body = captureBody("post", "apps/app-1/flags", { key: "f" });
			await runWrangler(
				`flagship flags create app-1 f --variation on=true --variation off=false --default-variation off --rule "priority=1; serve=on; when=msg equals a equals b"`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						conditions: [
							{ attribute: "msg", operator: "equals", value: "a equals b" },
						],
					},
				],
			});
		});

		it("parses JSON-style arrays for in operators", async ({ expect }) => {
			const body = captureBody("post", "apps/app-1/flags", { key: "f" });
			await runWrangler(
				`flagship flags create app-1 f --variation on=true --variation off=false --default-variation off --rule 'serve=on; when=country in ["US","CA"]'`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						conditions: [
							{ attribute: "country", operator: "in", value: ["US", "CA"] },
						],
					},
				],
			});
		});

		it("rejects empty and malformed condition expressions", async ({
			expect,
		}) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f --variation on=true --variation off=false --default-variation off --rule "serve=on; when="`
				)
			).rejects.toThrow(/Condition expression is empty/);
			await expect(
				runWrangler(
					`flagship flags create app-1 f --variation on=true --variation off=false --default-variation off --rule "serve=on; when=plan equals pro OR"`
				)
			).rejects.toThrow(/Logical operators must appear between conditions/);
		});

		it("rejects malformed rule JSON", async ({ expect }) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f --variation on=true --variation off=false --default-variation off --rule-json '{"conditions":[]}'`
				)
			).rejects.toThrow(/serve_variation/);
		});

		it("defaults new flags to boolean on/off variations", async ({
			expect,
		}) => {
			const body = captureBody("post", "apps/app-1/flags", {
				key: "simple-flag",
				type: "boolean",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			});
			await runWrangler("flagship flags create app-1 simple-flag");
			await expect(body).resolves.toMatchObject({
				default_variation: "off",
				variations: { on: true, off: false },
			});
		});

		it("lists flags and surfaces the next cursor", async ({ expect }) => {
			mockGet(
				"apps/app-1/flags",
				[
					{
						key: "new-ui",
						type: "boolean",
						enabled: true,
						default_variation: "off",
						variations: { on: true, off: false },
						rules: [],
					},
				],
				{ count: 1, cursor: "next-key" }
			);
			await runWrangler("flagship flags list app-1");
			expect(std.out).toContain("new-ui");
			expect(std.out).toContain("Next cursor: next-key");
		});

		it("renders a flag with variations and rules", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				type: "boolean",
				description: "Roll out the new UI",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [
					{
						priority: 1,
						serve_variation: "on",
						conditions: [
							{ attribute: "plan", operator: "equals", value: "pro" },
						],
						rollout: { percentage: 30, attribute: "user_id" },
					},
				],
			});
			await runWrangler("flagship flags get app-1 new-ui");
			expect(std.out).toContain("new-ui");
			expect(std.out).toContain("enabled");
			expect(std.out).toContain("off  false  default");
			expect(std.out).toContain('serve "on" when plan equals "pro"');
			expect(std.out).toContain("30% rollout by user_id");
		});

		it("renders has and not_has conditions", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				type: "boolean",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [
					{
						priority: 1,
						serve_variation: "on",
						conditions: [
							{ attribute: "tags", operator: "has", value: "beta" },
							{ attribute: "groups", operator: "not_has", value: 7 },
						],
					},
				],
			});
			await runWrangler("flagship flags get app-1 new-ui");
			expect(std.out).toContain(
				'serve "on" when tags has "beta" AND groups not_has 7'
			);
		});

		it("encodes flag keys in API paths", async ({ expect }) => {
			let url = "";
			msw.use(
				http.get(
					"*/accounts/:accountId/flagship/apps/app-1/flags/:flagKey",
					({ params, request }) => {
						url = request.url;
						expect(params.flagKey).toBe("foo/bar");
						return HttpResponse.json(
							createFetchResult(
								{
									key: "foo/bar",
									enabled: true,
									default_variation: "off",
									variations: { on: true, off: false },
									rules: [],
								},
								true
							)
						);
					},
					{ once: true }
				)
			);
			await runWrangler('flagship flags get app-1 "foo/bar"');
			expect(url).toContain("/flags/foo%2Fbar");
		});

		it("evaluates a flag with context", async ({ expect }) => {
			let url = "";
			msw.use(
				http.get(
					"*/accounts/:accountId/flagship/apps/app-1/evaluate",
					({ request }) => {
						url = request.url;
						return HttpResponse.json({
							flagKey: "new-ui",
							value: true,
							variant: "on",
							reason: "TARGETING_MATCH",
						});
					},
					{ once: true }
				)
			);
			await runWrangler(
				"flagship flags evaluate app-1 new-ui --context plan=pro --targeting-key user-1"
			);
			expect(url).toContain("flagKey=new-ui");
			expect(url).toContain("plan=pro");
			expect(url).toContain("targetingKey=user-1");
			expect(std.out).toContain("evaluated");
			expect(std.out).toContain("TARGETING_MATCH");
		});

		it("evaluates a flag from a standard API envelope", async ({ expect }) => {
			mockGet("apps/app-1/evaluate", {
				flagKey: "new-ui",
				value: true,
				variant: "on",
				reason: "DEFAULT",
			});
			await runWrangler("flagship flags evaluate app-1 new-ui");
			expect(std.out).toContain("new-ui");
			expect(std.out).toContain("true");
			expect(std.out).toContain("DEFAULT");
		});

		it("does not let context override the flag key", async ({ expect }) => {
			let url = "";
			msw.use(
				http.get(
					"*/accounts/:accountId/flagship/apps/app-1/evaluate",
					({ request }) => {
						url = request.url;
						return HttpResponse.json({ flagKey: "new-ui", value: true });
					},
					{ once: true }
				)
			);
			await runWrangler(
				"flagship flags evaluate app-1 new-ui --context flagKey=wrong"
			);
			const params = new URL(url).searchParams;
			expect(params.getAll("flagKey")).toEqual(["new-ui"]);
		});

		it("supports inspect, history, and eval aliases", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			});
			await runWrangler("flagship flags inspect app-1 new-ui");
			expect(std.out).toContain("new-ui");

			mockGet("apps/app-1/flags/new-ui/changelog", []);
			await runWrangler("flagship flags history app-1 new-ui");
			expect(std.out).toContain("No changelog entries");

			mockRawGet("apps/app-1/evaluate", { flagKey: "new-ui", value: false });
			await runWrangler("flagship flags eval app-1 new-ui");
			expect(std.out).toContain("new-ui");
		});

		it("toggles a flag via read-modify-write", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [{ priority: 1, serve_variation: "on", conditions: [] }],
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
				type: "boolean",
				enabled: false,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [{ priority: 1, serve_variation: "on", conditions: [] }],
			});
			await runWrangler("flagship flags update app-1 new-ui --disable");
			await expect(body).resolves.toEqual({
				key: "new-ui",
				description: undefined,
				enabled: false,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [{ priority: 1, serve_variation: "on", conditions: [] }],
			});
			expect(std.out).toContain("Updated flag");
			expect(std.out).toContain("disabled");
		});

		describe("public and metadata", () => {
			const base = {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			};

			it("sends public: true when creating with --public", async ({
				expect,
			}) => {
				const body = captureBody("post", "apps/app-1/flags", base);
				await runWrangler("flagship flags create app-1 new-ui --public");
				await expect(body).resolves.toMatchObject({ public: true });
			});

			it("does not send public when creating without --public", async ({
				expect,
			}) => {
				const body = captureBody("post", "apps/app-1/flags", base);
				await runWrangler("flagship flags create app-1 new-ui");
				await expect(body).resolves.not.toHaveProperty("public");
			});

			it("sends public: true on update --public", async ({ expect }) => {
				mockGet("apps/app-1/flags/new-ui", { ...base, public: false });
				const body = captureBody("put", "apps/app-1/flags/new-ui", base);
				await runWrangler("flagship flags update app-1 new-ui --public");
				await expect(body).resolves.toMatchObject({ public: true });
			});

			it("sends explicit public: false on update --no-public", async ({
				expect,
			}) => {
				mockGet("apps/app-1/flags/new-ui", { ...base, public: true });
				const body = captureBody("put", "apps/app-1/flags/new-ui", base);
				await runWrangler("flagship flags update app-1 new-ui --no-public");
				await expect(body).resolves.toMatchObject({ public: false });
			});

			it.for([true, false])(
				"keeps public: %s when update omits --public",
				async (isPublic, { expect }) => {
					mockGet("apps/app-1/flags/new-ui", { ...base, public: isPublic });
					const body = captureBody("put", "apps/app-1/flags/new-ui", base);
					await runWrangler("flagship flags update app-1 new-ui --disable");
					await expect(body).resolves.toMatchObject({
						enabled: false,
						public: isPublic,
					});
				}
			);

			it("keeps metadata when updating with --public", async ({ expect }) => {
				const metadata = { owner: "growth", ticket: 42 };
				mockGet("apps/app-1/flags/new-ui", { ...base, metadata });
				const body = captureBody("put", "apps/app-1/flags/new-ui", base);
				await runWrangler("flagship flags update app-1 new-ui --public");
				await expect(body).resolves.toMatchObject({ public: true, metadata });
			});

			it("keeps metadata when updating with --no-public", async ({
				expect,
			}) => {
				const metadata = { owner: "growth" };
				mockGet("apps/app-1/flags/new-ui", {
					...base,
					public: true,
					metadata,
				});
				const body = captureBody("put", "apps/app-1/flags/new-ui", base);
				await runWrangler("flagship flags update app-1 new-ui --no-public");
				await expect(body).resolves.toMatchObject({ public: false, metadata });
			});
		});

		it("deletes a flag with confirmation", async ({ expect }) => {
			mockConfirm({
				text: "Are you sure you want to delete the flag 'new-ui'?",
				result: true,
			});
			const body = captureBody("delete", "apps/app-1/flags/new-ui", {
				key: "new-ui",
			});
			await runWrangler("flagship flags delete app-1 new-ui");
			await expect(body).resolves.toBeNull();
			expect(std.out).toContain("Deleted flag 'new-ui'");
		});

		it("deletes a flag with --json (skips prompt, outputs result)", async ({
			expect,
		}) => {
			msw.use(
				http.delete(
					"*/accounts/:accountId/flagship/apps/app-1/flags/new-ui",
					() => HttpResponse.json(createFetchResult({ key: "new-ui" }, true)),
					{ once: true }
				)
			);
			await runWrangler("flagship flags delete app-1 new-ui --force --json");
			expect(JSON.parse(std.out)).toEqual({ key: "new-ui" });
		});

		it("deletes multiple flags given an app id and multiple keys", async ({
			expect,
		}) => {
			const deleted: string[] = [];
			msw.use(
				http.delete(
					"*/accounts/:accountId/flagship/apps/app-1/flags/:flagKey",
					({ params }) => {
						const key = String(params.flagKey);
						deleted.push(key);
						return HttpResponse.json(createFetchResult({ key }, true));
					}
				)
			);
			await runWrangler(
				"flagship flags delete app-1 alpha beta --force --json"
			);
			expect(deleted).toEqual(["alpha", "beta"]);
			expect(JSON.parse(std.out)).toEqual([{ key: "alpha" }, { key: "beta" }]);
		});

		it("requires an app id and at least one flag key", async ({ expect }) => {
			await expect(
				runWrangler("flagship flags delete app-1 --force")
			).rejects.toThrow(/Not enough non-option arguments/);
		});

		it("requires --force to delete with --json", async ({ expect }) => {
			await expect(
				runWrangler("flagship flags delete app-1 new-ui --json")
			).rejects.toThrow(/Pass --force/);
			expect(JSON.parse(std.out)).toEqual({
				error:
					"Pass --force to skip the confirmation prompt when using --json.",
			});
		});

		it("continues deleting after a failure and reports it", async ({
			expect,
		}) => {
			const deleted: string[] = [];
			msw.use(
				http.delete(
					"*/accounts/:accountId/flagship/apps/app-1/flags/:flagKey",
					({ params }) => {
						const key = String(params.flagKey);
						if (key === "beta") {
							return HttpResponse.json(
								createFetchResult(null, false, [
									{ code: 1000, message: "flag is locked" },
								]),
								{ status: 500 }
							);
						}
						deleted.push(key);
						return HttpResponse.json(createFetchResult({ key }, true));
					}
				)
			);
			await expect(
				runWrangler("flagship flags delete app-1 alpha beta gamma --force")
			).rejects.toThrow(/Failed to process 1 of the requested items/);
			expect(deleted).toEqual(["alpha", "gamma"]);
			expect(std.out).toContain("Deleted flag 'alpha'");
			expect(std.out).toContain("Deleted flag 'gamma'");
		});

		it("reports bulk failures as JSON when using --json", async ({
			expect,
		}) => {
			msw.use(
				http.delete(
					"*/accounts/:accountId/flagship/apps/app-1/flags/:flagKey",
					({ params }) => {
						const key = String(params.flagKey);
						if (key === "beta") {
							return HttpResponse.json(
								createFetchResult(null, false, [
									{ code: 1000, message: "flag is locked" },
								]),
								{ status: 500 }
							);
						}
						return HttpResponse.json(createFetchResult({ key }, true));
					}
				)
			);
			await expect(
				runWrangler(
					"flagship flags delete app-1 alpha beta gamma --force --json"
				)
			).rejects.toThrow(/Failed to process 1 of the requested items/);
			expect(JSON.parse(std.out)).toMatchObject({
				results: [{ key: "alpha" }, { key: "gamma" }],
				failures: [{ target: "beta" }],
			});
		});

		it("shows the flag changelog", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui/changelog", [
				{
					flag_key: "new-ui",
					event: "create",
					after: {
						key: "new-ui",
						enabled: true,
						default_variation: "off",
						variations: { on: true, off: false },
						rules: [],
						updated_at: "2026-01-02",
						updated_by: "dev@cloudflare.com",
					},
				},
			]);
			await runWrangler("flagship flags changelog app-1 new-ui");
			expect(std.out).toContain("create");
			expect(std.out).toContain("dev@cloudflare.com");
		});

		it("enables a flag without re-specifying its definition", async ({
			expect,
		}) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: false,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			});
			await runWrangler("flagship flags enable app-1 new-ui");
			await expect(body).resolves.toMatchObject({ enabled: true });
			expect(std.out).toContain("Enabled flag");
		});

		it("keeps flag metadata when updating a flag", async ({ expect }) => {
			const metadata = { owner: "growth", ticket: 42 };
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: false,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
				metadata,
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
				metadata,
			});
			await runWrangler("flagship flags enable app-1 new-ui");
			await expect(body).resolves.toMatchObject({ enabled: true, metadata });
		});

		it("keeps the public setting when updating a flag", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: false,
				public: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				public: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			});
			await runWrangler("flagship flags enable app-1 new-ui");
			await expect(body).resolves.toMatchObject({
				enabled: true,
				public: true,
			});
		});

		it("disables multiple flags", async ({ expect }) => {
			const updated: string[] = [];
			msw.use(
				http.get(
					"*/accounts/:accountId/flagship/apps/app-1/flags/:flagKey",
					({ params }) =>
						HttpResponse.json(
							createFetchResult(
								{
									key: String(params.flagKey),
									enabled: true,
									default_variation: "off",
									variations: { on: true, off: false },
									rules: [],
								},
								true
							)
						)
				),
				http.put(
					"*/accounts/:accountId/flagship/apps/app-1/flags/:flagKey",
					async ({ params, request }) => {
						const body = await request.json();
						expect(body).toMatchObject({ enabled: false });
						updated.push(String(params.flagKey));
						return HttpResponse.json(createFetchResult(body, true));
					}
				)
			);
			await runWrangler("flagship flags disable app-1 alpha beta --json");
			expect(updated).toEqual(["alpha", "beta"]);
			expect(JSON.parse(std.out)).toMatchObject([
				{ key: "alpha", enabled: false },
				{ key: "beta", enabled: false },
			]);
		});

		it("reports failures when a bulk toggle partially fails", async ({
			expect,
		}) => {
			msw.use(
				http.get(
					"*/accounts/:accountId/flagship/apps/app-1/flags/:flagKey",
					({ params }) => {
						const key = String(params.flagKey);
						if (key === "missing") {
							return HttpResponse.json(
								createFetchResult(null, false, [
									{ code: 1001, message: "flag not found" },
								]),
								{ status: 404 }
							);
						}
						return HttpResponse.json(
							createFetchResult(
								{
									key,
									enabled: true,
									default_variation: "off",
									variations: { on: true, off: false },
									rules: [],
								},
								true
							)
						);
					}
				),
				http.put(
					"*/accounts/:accountId/flagship/apps/app-1/flags/:flagKey",
					async ({ request }) =>
						HttpResponse.json(createFetchResult(await request.json(), true))
				)
			);
			await expect(
				runWrangler("flagship flags disable app-1 alpha missing")
			).rejects.toThrow(/Failed to process 1 of the requested items/);
			expect(std.out).toContain("Disabled flag");
		});

		it("sets the default variation", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [{ priority: 1, serve_variation: "on", conditions: [] }],
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "on",
				variations: { on: true, off: false },
				rules: [],
			});
			await runWrangler(
				"flagship flags set app-1 new-ui --variation=on --clear-rules"
			);
			await expect(body).resolves.toMatchObject({
				default_variation: "on",
				rules: [],
			});
			expect(std.out).toContain('Set default variation to "on"');
		});

		it("clears the description when passed an empty string", async ({
			expect,
		}) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				description: "old description",
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
			});
			await runWrangler('flagship flags update app-1 new-ui --description ""');
			await expect(body).resolves.toMatchObject({ description: null });
		});

		it("configures a weighted split", async ({ expect }) => {
			mockGet("apps/app-1/flags/model", {
				key: "model",
				enabled: true,
				default_variation: "stable",
				variations: { stable: "v1", candidate: "v2" },
				rules: [],
			});
			const body = captureBody("put", "apps/app-1/flags/model", {
				key: "model",
				enabled: true,
				default_variation: "stable",
				variations: { stable: "v1", candidate: "v2" },
				rules: [],
			});
			await runWrangler(
				"flagship flags split app-1 model --by user_id --weight stable=95 --weight candidate=5"
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						priority: 1,
						serve_variation: "stable",
						rollout: { percentage: 95, attribute: "user_id" },
					},
					{
						priority: 2,
						serve_variation: "candidate",
						rollout: { percentage: 100, attribute: "user_id" },
					},
				],
			});
			expect(std.out).toContain("Updated split");
		});

		it("rounds split thresholds to two decimal places", async ({ expect }) => {
			const flag = {
				key: "model",
				enabled: true,
				default_variation: "a",
				variations: { a: "v1", b: "v2", c: "v3" },
				rules: [],
			};
			mockGet("apps/app-1/flags/model", flag);
			const body = captureBody("put", "apps/app-1/flags/model", flag);
			await runWrangler(
				"flagship flags split app-1 model -w a=1 -w b=1 -w c=1"
			);
			const { rules } = (await body) as {
				rules: Array<{ rollout: { percentage: number } }>;
			};
			expect(rules.map((rule) => rule.rollout.percentage)).toEqual([
				33.33, 66.67, 100,
			]);
		});

		it("configures a single rollout", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			});
			await runWrangler(
				"flagship flags rollout app-1 new-ui --to on --percentage 25 --by user_id"
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						priority: 1,
						serve_variation: "on",
						rollout: { percentage: 25, attribute: "user_id" },
					},
				],
			});
			expect(std.out).toContain("Updated rollout");
		});

		it("rejects a non-finite rollout percentage", async ({ expect }) => {
			await expect(
				runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage NaN"
				)
			).rejects.toThrow(/--percentage must be between 0 and 100/);
		});

		describe("rollout and split rule placement", () => {
			const proRule = {
				priority: 1,
				serve_variation: "on",
				conditions: [{ attribute: "plan", operator: "equals", value: "pro" }],
			};
			const betaRule = {
				priority: 3,
				serve_variation: "off",
				conditions: [{ attribute: "beta", operator: "equals", value: true }],
			};
			function flagWithRules(rules: unknown[]) {
				return {
					key: "new-ui",
					enabled: true,
					default_variation: "off",
					variations: { on: true, off: false },
					rules,
				};
			}
			function mockFlag(rules: unknown[]) {
				mockGet("apps/app-1/flags/new-ui", flagWithRules(rules));
			}
			function mockFlagAndCapture(rules: unknown[]) {
				mockFlag(rules);
				return captureBody(
					"put",
					"apps/app-1/flags/new-ui",
					flagWithRules(rules)
				);
			}

			it("preserves targeting rules and appends the rollout after them", async ({
				expect,
			}) => {
				const body = mockFlagAndCapture([proRule, betaRule]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 25 --by user_id"
				);
				await expect(body).resolves.toMatchObject({
					rules: [
						proRule,
						betaRule,
						{
							priority: 4,
							conditions: [],
							serve_variation: "on",
							rollout: { percentage: 25, attribute: "user_id" },
						},
					],
				});
			});

			it("runs without a prompt with --json", async ({ expect }) => {
				const body = mockFlagAndCapture([proRule]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 25 --json"
				);
				const sent = (await body) as { rules: unknown[] };
				expect(sent.rules).toEqual([
					proRule,
					{
						priority: 2,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 25 },
					},
				]);
			});

			it("appends a 100% rollout after targeting rules", async ({ expect }) => {
				const body = mockFlagAndCapture([proRule, betaRule]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 100"
				);
				const sent = (await body) as { rules: unknown[] };
				expect(sent.rules).toEqual([
					proRule,
					betaRule,
					{
						priority: 4,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 100 },
					},
				]);
			});

			it("sets the default variation from --from when appending a rollout", async ({
				expect,
			}) => {
				const body = mockFlagAndCapture([proRule]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to off --percentage 25 --from on"
				);
				await expect(body).resolves.toMatchObject({
					default_variation: "on",
					rules: [
						proRule,
						{
							priority: 2,
							serve_variation: "off",
							rollout: { percentage: 25 },
						},
					],
				});
			});

			it("updates a percentage rule that precedes a static catch-all rule", async ({
				expect,
			}) => {
				const catchAll = {
					priority: 2,
					conditions: [],
					serve_variation: "off",
				};
				const body = mockFlagAndCapture([
					{
						priority: 1,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 10 },
					},
					catchAll,
				]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 20"
				);
				const sent = (await body) as { rules: unknown[] };
				expect(sent.rules).toEqual([
					{
						priority: 1,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 20 },
					},
					catchAll,
				]);
			});

			it("errors when updating a percentage rule that precedes a static catch-all to 100%", async ({
				expect,
			}) => {
				mockFlag([
					{
						priority: 1,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 10 },
					},
					{ priority: 2, conditions: [], serve_variation: "off" },
				]);
				const error = await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 100"
				).then(
					() => undefined,
					(e: unknown) => e
				);
				expect(error).toBeInstanceOf(UserError);
				const { message } = error as UserError;
				expect(message).toMatch(/would never be reached/);
				expect(message).toMatch(
					/rule at priority 2 already serves "off" to all remaining traffic/
				);
				expect(message).toMatch(/rules delete/);
				expect(message).not.toMatch(/reorder/);
			});

			it("errors when updating a 100% rollout that sits behind a static catch-all", async ({
				expect,
			}) => {
				mockFlag([
					{ priority: 1, conditions: [], serve_variation: "off" },
					{
						priority: 2,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 100 },
					},
				]);
				const error = await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 100"
				).then(
					() => undefined,
					(e: unknown) => e
				);
				expect(error).toBeInstanceOf(UserError);
				const { message } = error as UserError;
				expect(message).toMatch(
					/rule at priority 1 already serves "off" to all traffic/
				);
				expect(message).toMatch(/can never be reached/);
				expect(message).toMatch(/--percentage 0/);
			});

			it("removes a 100% rollout that sits behind a static catch-all with --percentage 0", async ({
				expect,
			}) => {
				const body = mockFlagAndCapture([
					{ priority: 1, conditions: [], serve_variation: "off" },
					{
						priority: 2,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 100 },
					},
				]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 0"
				);
				expect(((await body) as { rules: unknown[] }).rules).toEqual([
					{ priority: 1, conditions: [], serve_variation: "off" },
				]);
			});

			it("updates a percentage rule that precedes a targeting rule in place", async ({
				expect,
			}) => {
				const body = mockFlagAndCapture([
					{
						priority: 1,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 25, attribute: "user_id" },
					},
					betaRule,
				]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 50"
				);
				const sent = (await body) as { rules: unknown[] };
				expect(sent.rules).toEqual([
					{
						priority: 1,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 50, attribute: "user_id" },
					},
					betaRule,
				]);
			});

			it("updates an existing 0% percentage rule in place", async ({
				expect,
			}) => {
				const body = mockFlagAndCapture([
					proRule,
					{
						priority: 2,
						conditions: [],
						serve_variation: "off",
						rollout: { percentage: 0 },
					},
				]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 30"
				);
				const sent = (await body) as { rules: unknown[] };
				expect(sent.rules).toEqual([
					proRule,
					{
						priority: 2,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 30 },
					},
				]);
			});

			it("removes an existing 0% percentage rule with --percentage 0", async ({
				expect,
			}) => {
				const body = mockFlagAndCapture([
					proRule,
					{
						priority: 2,
						conditions: [],
						serve_variation: "off",
						rollout: { percentage: 0 },
					},
					betaRule,
				]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 0"
				);
				const sent = (await body) as { rules: unknown[] };
				expect(sent.rules).toEqual([proRule, betaRule]);
			});

			it("appends at the highest priority plus one when the API returns rules out of order", async ({
				expect,
			}) => {
				const body = mockFlagAndCapture([betaRule, proRule]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 25"
				);
				const sent = (await body) as { rules: unknown[] };
				expect(sent.rules).toEqual([
					betaRule,
					proRule,
					{
						priority: 4,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 25 },
					},
				]);
			});

			it("updates the percentage rule in place when the API returns rules out of order", async ({
				expect,
			}) => {
				const body = mockFlagAndCapture([
					betaRule,
					{
						priority: 2,
						conditions: [],
						serve_variation: "off",
						rollout: { percentage: 25 },
					},
					proRule,
				]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 40"
				);
				const sent = (await body) as { rules: unknown[] };
				expect(sent.rules).toEqual([
					betaRule,
					{
						priority: 2,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 40 },
					},
					proRule,
				]);
			});

			it("keeps unknown rollout fields when updating a percentage rule in place", async ({
				expect,
			}) => {
				const rolloutWithExtra: Record<string, unknown> = {
					percentage: 10,
					attribute: "user_id",
					seed: 42,
				};
				const body = mockFlagAndCapture([
					proRule,
					{
						priority: 2,
						conditions: [],
						serve_variation: "on",
						rollout: rolloutWithExtra,
					},
				]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 20"
				);
				const sent = (await body) as { rules: unknown[] };
				expect(sent.rules).toEqual([
					proRule,
					{
						priority: 2,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 20, attribute: "user_id", seed: 42 },
					},
				]);
			});

			it("outputs the unchanged flag as JSON without updating it when percentage is 0 and there is no percentage rule", async ({
				expect,
			}) => {
				mockFlag([proRule]);
				let updated = false;
				msw.use(
					http.put(
						"*/accounts/:accountId/flagship/apps/app-1/flags/new-ui",
						() => {
							updated = true;
							return HttpResponse.json(createFetchResult(null, true));
						}
					)
				);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 0 --json"
				);
				expect(updated).toBe(false);
				expect(JSON.parse(std.out)).toEqual(flagWithRules([proRule]));
			});

			it("updates an existing percentage rule in place and keeps its attribute", async ({
				expect,
			}) => {
				const body = mockFlagAndCapture([
					proRule,
					{
						priority: 5,
						serve_variation: "off",
						conditions: [],
						rollout: { percentage: 25, attribute: "user_id" },
					},
				]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 50"
				);
				await expect(body).resolves.toMatchObject({
					rules: [
						proRule,
						{
							priority: 5,
							conditions: [],
							serve_variation: "on",
							rollout: { percentage: 50, attribute: "user_id" },
						},
					],
				});
			});

			it("overrides the attribute of an existing percentage rule with --by", async ({
				expect,
			}) => {
				const body = mockFlagAndCapture([
					{
						priority: 2,
						serve_variation: "on",
						conditions: [],
						rollout: { percentage: 25, attribute: "user_id" },
					},
				]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 50 --by org_id"
				);
				await expect(body).resolves.toMatchObject({
					rules: [
						{ priority: 2, rollout: { percentage: 50, attribute: "org_id" } },
					],
				});
			});

			it("removes only the percentage rule when percentage is 0", async ({
				expect,
			}) => {
				const body = mockFlagAndCapture([
					proRule,
					{
						priority: 2,
						serve_variation: "on",
						conditions: [],
						rollout: { percentage: 25, attribute: "user_id" },
					},
					betaRule,
				]);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 0 --from on"
				);
				const sent = (await body) as {
					default_variation: string;
					rules: unknown[];
				};
				expect(sent.default_variation).toBe("off");
				expect(sent.rules).toEqual([proRule, betaRule]);
			});

			it("does not update the flag when percentage is 0 and there is no percentage rule", async ({
				expect,
			}) => {
				mockFlag([proRule]);
				let updated = false;
				msw.use(
					http.put(
						"*/accounts/:accountId/flagship/apps/app-1/flags/new-ui",
						() => {
							updated = true;
							return HttpResponse.json(createFetchResult(null, true));
						}
					)
				);
				await runWrangler(
					"flagship flags rollout app-1 new-ui --to on --percentage 0"
				);
				expect(updated).toBe(false);
				expect(std.out).toContain(
					"No percentage rollout rule to remove; flag unchanged."
				);
				expect(std.out).not.toContain("Updated rollout");
			});

			it("errors when removing a rollout from a flag with multiple percentage rules", async ({
				expect,
			}) => {
				mockFlag([
					{
						priority: 1,
						serve_variation: "on",
						conditions: [],
						rollout: { percentage: 50 },
					},
					{
						priority: 2,
						serve_variation: "off",
						conditions: [],
						rollout: { percentage: 100 },
					},
				]);
				await expect(
					runWrangler(
						"flagship flags rollout app-1 new-ui --to on --percentage 0"
					)
				).rejects.toThrow(/multiple percentage rules \(at priorities 1, 2\)/);
			});

			it("errors when the flag has multiple percentage rules", async ({
				expect,
			}) => {
				mockFlag([
					{
						priority: 1,
						serve_variation: "on",
						conditions: [],
						rollout: { percentage: 50 },
					},
					{
						priority: 2,
						serve_variation: "off",
						conditions: [],
						rollout: { percentage: 100 },
					},
				]);
				await expect(
					runWrangler(
						"flagship flags rollout app-1 new-ui --to on --percentage 10"
					)
				).rejects.toThrow(/multiple percentage rules \(at priorities 1, 2\)/);
			});

			it("errors when the flag has a static catch-all rule", async ({
				expect,
			}) => {
				mockFlag([
					proRule,
					{ priority: 2, serve_variation: "on", conditions: [] },
				]);
				await expect(
					runWrangler(
						"flagship flags rollout app-1 new-ui --to on --percentage 10"
					)
				).rejects.toThrow(/rule at priority 2 that serves "on" to all traffic/);
			});

			it("errors when updating to 100% would shadow later rules", async ({
				expect,
			}) => {
				mockFlag([
					{
						priority: 1,
						serve_variation: "on",
						conditions: [],
						rollout: { percentage: 25 },
					},
					betaRule,
				]);
				await expect(
					runWrangler(
						"flagship flags rollout app-1 new-ui --to on --percentage 100"
					)
				).rejects.toThrow(
					/would never be reached\. Use `wrangler flagship flags rules reorder --order <priorities>` to move the percentage rule last/
				);
			});

			it("splits traffic after targeting rules, replacing previous percentage rules", async ({
				expect,
			}) => {
				const body = mockFlagAndCapture([
					proRule,
					{
						priority: 2,
						serve_variation: "on",
						conditions: [],
						rollout: { percentage: 10 },
					},
					betaRule,
				]);
				await runWrangler(
					"flagship flags split app-1 new-ui --by user_id -w off=75 -w on=25"
				);
				const sent = (await body) as { rules: unknown[] };
				expect(sent.rules).toEqual([
					proRule,
					betaRule,
					{
						priority: 4,
						conditions: [],
						serve_variation: "off",
						rollout: { percentage: 75, attribute: "user_id" },
					},
					{
						priority: 5,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 100, attribute: "user_id" },
					},
				]);
			});

			it("errors on split when the flag has a static catch-all rule", async ({
				expect,
			}) => {
				mockFlag([
					proRule,
					{ priority: 2, serve_variation: "off", conditions: [] },
				]);
				await expect(
					runWrangler("flagship flags split app-1 new-ui -w on=50 -w off=50")
				).rejects.toThrow(
					/rule at priority 2 that serves "off" to all traffic/
				);
			});

			it("reports an unknown split variation before a static catch-all rule", async ({
				expect,
			}) => {
				mockGet("apps/app-1/flags/model", {
					key: "model",
					enabled: true,
					default_variation: "stable",
					variations: { stable: "v1", candidate: "v2" },
					rules: [{ priority: 1, conditions: [], serve_variation: "stable" }],
				});
				const error = await runWrangler(
					"flagship flags split app-1 model -w bogus=50 -w stable=50"
				).then(
					() => undefined,
					(e: unknown) => e
				);
				expect(error).toBeInstanceOf(UserError);
				expect((error as UserError).message).toMatch(
					/Unknown variation "bogus"/
				);
				expect((error as UserError).message).not.toMatch(/to all traffic/);
			});

			it("errors on split with an unknown --default-variation", async ({
				expect,
			}) => {
				mockFlag([proRule]);
				await expect(
					runWrangler(
						"flagship flags split app-1 new-ui -w on=50 -w off=50 --default-variation missing"
					)
				).rejects.toThrow(
					/Default variation "missing" is not one of the flag's variations/
				);
			});
		});

		it("supports the ls alias", async ({ expect }) => {
			mockGet("apps/app-1/flags", []);
			await runWrangler("flagship flags ls app-1");
			expect(std.out).toContain("No flags in this app yet");
		});
	});

	describe("rule parsing and validation", () => {
		it("detects the operator by position, not list order", async ({
			expect,
		}) => {
			const body = captureBody("post", "apps/app-1/flags", { key: "f" });
			await runWrangler(
				`flagship flags create app-1 f -V on=true -V off=false --default off --rule "serve=on; when=desc contains x equals y"`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						conditions: [
							{ attribute: "desc", operator: "contains", value: "x equals y" },
						],
					},
				],
			});
		});

		it("parses OR groups into a nested condition", async ({ expect }) => {
			const body = captureBody("post", "apps/app-1/flags", { key: "f" });
			await runWrangler(
				`flagship flags create app-1 f -V on=true -V off=false --default off --rule "serve=on; when=plan equals pro OR plan equals team"`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						conditions: [
							{
								logical_operator: "OR",
								clauses: [
									{ attribute: "plan", operator: "equals", value: "pro" },
									{ attribute: "plan", operator: "equals", value: "team" },
								],
							},
						],
					},
				],
			});
		});

		it("gives AND higher precedence than OR", async ({ expect }) => {
			const body = captureBody("post", "apps/app-1/flags", { key: "f" });
			await runWrangler(
				`flagship flags create app-1 f -V on=true -V off=false --default off --rule "serve=on; when=a equals 1 AND b equals 2 OR c equals 3"`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						conditions: [
							{
								logical_operator: "OR",
								clauses: [
									{
										logical_operator: "AND",
										clauses: [
											{ attribute: "a", operator: "equals", value: 1 },
											{ attribute: "b", operator: "equals", value: 2 },
										],
									},
									{ attribute: "c", operator: "equals", value: 3 },
								],
							},
						],
					},
				],
			});
		});

		it("auto-assigns rule priorities by declaration order", async ({
			expect,
		}) => {
			const body = captureBody("post", "apps/app-1/flags", { key: "f" });
			await runWrangler(
				`flagship flags create app-1 f -V on=true -V off=false --default off --rule "serve=on; when=plan equals pro" --rule "serve=off; when=plan equals free"`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{ priority: 1, serve_variation: "on" },
					{ priority: 2, serve_variation: "off" },
				],
			});
		});

		it("rejects duplicate rule priorities", async ({ expect }) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule "priority=1; serve=on; when=plan equals pro" --rule "priority=1; serve=off; when=plan equals free"`
				)
			).rejects.toThrow(/Duplicate rule priority 1/);
		});

		it("rejects a default variation that is not defined", async ({
			expect,
		}) => {
			await expect(
				runWrangler(
					"flagship flags create app-1 f -V on=true -V off=false --default nope"
				)
			).rejects.toThrow(/Default variation "nope" is not one of/);
		});

		it("rejects a rule that serves an unknown variation", async ({
			expect,
		}) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule "serve=maybe; when=plan equals pro"`
				)
			).rejects.toThrow(/serves unknown variation "maybe"/);
		});

		it("treats lowercase and/or inside a value literally", async ({
			expect,
		}) => {
			const body = captureBody("post", "apps/app-1/flags", { key: "f" });
			await runWrangler(
				`flagship flags create app-1 f -V on=true -V off=false --default off --rule "serve=on; when=name equals tom and jerry"`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						conditions: [
							{
								attribute: "name",
								operator: "equals",
								value: "tom and jerry",
							},
						],
					},
				],
			});
		});

		it("keeps numeric-looking values that do not round-trip as strings", async ({
			expect,
		}) => {
			const body = captureBody("post", "apps/app-1/flags", { key: "f" });
			await runWrangler(
				`flagship flags create app-1 f -V on=true -V off=false --default off --rule "serve=on; when=code equals 007"`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						conditions: [
							{ attribute: "code", operator: "equals", value: "007" },
						],
					},
				],
			});
		});

		it("treats quoted values literally, including reserved words", async ({
			expect,
		}) => {
			const body = captureBody("post", "apps/app-1/flags", { key: "f" });
			await runWrangler(
				`flagship flags create app-1 f -V on=true -V off=false --default off --rule 'serve=on; when=title equals "WAR AND PEACE" OR title equals "tom; jerry"'`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						conditions: [
							{
								logical_operator: "OR",
								clauses: [
									{
										attribute: "title",
										operator: "equals",
										value: "WAR AND PEACE",
									},
									{
										attribute: "title",
										operator: "equals",
										value: "tom; jerry",
									},
								],
							},
						],
					},
				],
			});
		});

		it("does not split on AND/OR inside a bracketed list", async ({
			expect,
		}) => {
			const body = captureBody("post", "apps/app-1/flags", { key: "f" });
			await runWrangler(
				`flagship flags create app-1 f -V on=true -V off=false --default off --rule 'serve=on; when=country in ["AND","OR"]'`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						conditions: [
							{ attribute: "country", operator: "in", value: ["AND", "OR"] },
						],
					},
				],
			});
		});

		it("rejects an unterminated quote in a condition", async ({ expect }) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule 'serve=on; when=title equals "oops'`
				)
			).rejects.toThrow(/Unterminated double quote/);
		});

		it("rejects a malformed bracketed list", async ({ expect }) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule "serve=on; when=country in [US,CA"`
				)
			).rejects.toThrow(/Unterminated "\["/);
		});

		it("rejects an empty list item", async ({ expect }) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule "serve=on; when=country in [US,,CA]"`
				)
			).rejects.toThrow(/List items must not be empty/);
		});

		it("rejects a condition with no value", async ({ expect }) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule "serve=on; when=plan equals"`
				)
			).rejects.toThrow(/Could not find a valid operator|missing a value/);
		});

		it("rejects a rollout with multiple @ separators", async ({ expect }) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule "serve=on; rollout=30%@user@id"`
				)
			).rejects.toThrow(/single non-empty attribute/);
		});

		it("rejects a rollout with an empty percentage", async ({ expect }) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule "serve=on; rollout=@user_id"`
				)
			).rejects.toThrow(/Expected a percentage between 0 and 100/);
		});

		it("rejects duplicate variation names", async ({ expect }) => {
			await expect(
				runWrangler(
					"flagship flags create app-1 f -V on=true -V on=false --default on"
				)
			).rejects.toThrow(/Duplicate variation "on"/);
		});

		it("rejects a non-finite number variation", async ({ expect }) => {
			await expect(
				runWrangler(
					"flagship flags create app-1 f --type number -V big=Infinity --default big"
				)
			).rejects.toThrow(/not a valid finite number/);
		});

		it("rejects variations with inconsistent inferred types", async ({
			expect,
		}) => {
			await expect(
				runWrangler(
					"flagship flags create app-1 f -V a=true -V b=5 --default a"
				)
			).rejects.toThrow(/Variation "b" is number but variation "a" is boolean/);
		});

		it("rejects --set-variation introducing an inconsistent type", async ({
			expect,
		}) => {
			mockGet("apps/app-1/flags/f", {
				key: "f",
				enabled: true,
				default_variation: "on",
				variations: { on: true, off: false },
				rules: [],
			});
			await expect(
				runWrangler("flagship flags update app-1 f --set-variation extra=5")
			).rejects.toThrow(
				/Variation "extra" is number but variation "on" is boolean/
			);
		});

		it("rejects unknown fields in --rule-json", async ({ expect }) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule-json '{"serve_variation":"on","conditions":[],"bogus":1}'`
				)
			).rejects.toThrow(/Unexpected field "bogus"/);
		});

		for (const caseSensitive of [true, false]) {
			it(`accepts case_sensitive: ${caseSensitive} on conditions in --rule-json`, async ({
				expect,
			}) => {
				const body = captureBody("post", "apps/app-1/flags", { key: "f" });
				const conditions = [
					{
						attribute: "plan",
						operator: "equals",
						value: "Pro",
						case_sensitive: caseSensitive,
					},
					{
						logical_operator: "OR",
						clauses: [
							{
								attribute: "country",
								operator: "in",
								value: ["US"],
								case_sensitive: caseSensitive,
							},
							{ attribute: "email", operator: "ends_with", value: ".com" },
						],
					},
				];
				await runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule-json '${JSON.stringify({ serve_variation: "on", conditions })}'`
				);
				await expect(body).resolves.toMatchObject({
					rules: [{ priority: 1, serve_variation: "on", conditions }],
				});
			});
		}

		it("accepts case_sensitive: false on a condition in --add-rule-json", async ({
			expect,
		}) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
			});
			await runWrangler(
				`flagship flags update app-1 new-ui --add-rule-json '{"serve_variation":"on","conditions":[{"attribute":"plan","operator":"equals","value":"Pro","case_sensitive":false}]}'`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						priority: 1,
						serve_variation: "on",
						conditions: [
							{
								attribute: "plan",
								operator: "equals",
								value: "Pro",
								case_sensitive: false,
							},
						],
					},
				],
			});
		});

		for (const value of ['"false"', "0", "1", "null", "{}", "[]"]) {
			it(`rejects a non-boolean condition case_sensitive (${value}) in --rule-json`, async ({
				expect,
			}) => {
				await expect(
					runWrangler(
						`flagship flags create app-1 f -V on=true -V off=false --default off --rule-json '{"serve_variation":"on","conditions":[{"attribute":"plan","operator":"equals","value":"Pro","case_sensitive":${value}}]}'`
					)
				).rejects.toThrow(
					/Expected condition "case_sensitive" to be a boolean/
				);
				await expect(
					runWrangler(
						`flagship flags create app-1 f -V on=true -V off=false --default off --rule-json '{"serve_variation":"on","conditions":[{"logical_operator":"AND","clauses":[{"attribute":"plan","operator":"equals","value":"Pro","case_sensitive":${value}}]}]}'`
					)
				).rejects.toThrow(
					/Expected condition "case_sensitive" to be a boolean/
				);
			});
		}

		it("rejects case_sensitive on a rule or a logical group in --rule-json", async ({
			expect,
		}) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule-json '{"serve_variation":"on","case_sensitive":false,"conditions":[]}'`
				)
			).rejects.toThrow(/Unexpected field "case_sensitive"/);
			await expect(
				runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule-json '{"serve_variation":"on","conditions":[{"logical_operator":"AND","case_sensitive":false,"clauses":[{"attribute":"plan","operator":"equals","value":"Pro"}]}]}'`
				)
			).rejects.toThrow(/Unexpected field "case_sensitive"/);
		});

		it("rejects a --rule-json condition mixing logical and base fields", async ({
			expect,
		}) => {
			await expect(
				runWrangler(
					`flagship flags create app-1 f -V on=true -V off=false --default off --rule-json '{"serve_variation":"on","conditions":[{"logical_operator":"AND","clauses":[],"attribute":"x"}]}'`
				)
			).rejects.toThrow(/Unexpected field "attribute"/);
		});

		describe("has and not_has operators", () => {
			const create =
				"flagship flags create app-1 f -V on=true -V off=false --default off";

			it.for([
				["tags has beta", "tags", "has", "beta"],
				["tags not_has beta", "tags", "not_has", "beta"],
				["tags has 5", "tags", "has", 5],
				["tags not_has true", "tags", "not_has", true],
				['tags has "two words"', "tags", "has", "two words"],
				['a equals "x has y"', "a", "equals", "x has y"],
				["a has x not_has y", "a", "has", "x not_has y"],
				["a not_has x has y", "a", "not_has", "x has y"],
				["hasBeta equals true", "hasBeta", "equals", true],
				["has_beta not_has true", "has_beta", "not_has", true],
				["has has beta", "has", "has", "beta"],
			])(
				"parses the shorthand condition %s",
				async ([condition, attribute, operator, value], { expect }) => {
					const body = captureBody("post", "apps/app-1/flags", { key: "f" });
					await runWrangler(
						`${create} --rule '${`serve=on; when=${condition}`}'`
					);
					await expect(body).resolves.toMatchObject({
						rules: [{ conditions: [{ attribute, operator, value }] }],
					});
				}
			);

			it("combines has and not_has with AND/OR", async ({ expect }) => {
				const body = captureBody("post", "apps/app-1/flags", { key: "f" });
				await runWrangler(
					`${create} --rule "serve=on; when=tags has beta AND tags not_has internal OR country in [US]"`
				);
				await expect(body).resolves.toMatchObject({
					rules: [
						{
							conditions: [
								{
									logical_operator: "OR",
									clauses: [
										{
											logical_operator: "AND",
											clauses: [
												{ attribute: "tags", operator: "has", value: "beta" },
												{
													attribute: "tags",
													operator: "not_has",
													value: "internal",
												},
											],
										},
										{ attribute: "country", operator: "in", value: ["US"] },
									],
								},
							],
						},
					],
				});
			});

			it.for(["has", "not_has"])(
				"accepts %s in --rule-json with a scalar value",
				async (operator, { expect }) => {
					const body = captureBody("post", "apps/app-1/flags", { key: "f" });
					await runWrangler(
						`${create} --rule-json '{"serve_variation":"on","conditions":[{"attribute":"tags","operator":"${operator}","value":"beta"}]}'`
					);
					await expect(body).resolves.toMatchObject({
						rules: [
							{
								conditions: [{ attribute: "tags", operator, value: "beta" }],
							},
						],
					});
				}
			);

			it("accepts numeric and boolean values in --rule-json", async ({
				expect,
			}) => {
				const body = captureBody("post", "apps/app-1/flags", { key: "f" });
				await runWrangler(
					`${create} --rule-json '{"serve_variation":"on","conditions":[{"attribute":"ids","operator":"has","value":7},{"attribute":"flags","operator":"not_has","value":false}]}'`
				);
				await expect(body).resolves.toMatchObject({
					rules: [
						{
							conditions: [
								{ attribute: "ids", operator: "has", value: 7 },
								{ attribute: "flags", operator: "not_has", value: false },
							],
						},
					],
				});
			});

			const existingFlag = {
				key: "f",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [{ priority: 1, serve_variation: "on", conditions: [] }],
			};

			it.for(["has", "not_has"])(
				"accepts %s in --add-rule",
				async (operator, { expect }) => {
					mockGet("apps/app-1/flags/f", existingFlag);
					const body = captureBody("put", "apps/app-1/flags/f", { key: "f" });
					await runWrangler(
						`flagship flags update app-1 f --add-rule "serve=off; when=tags ${operator} beta"`
					);
					await expect(body).resolves.toMatchObject({
						rules: [
							{ priority: 1, serve_variation: "on" },
							{
								priority: 2,
								serve_variation: "off",
								conditions: [{ attribute: "tags", operator, value: "beta" }],
							},
						],
					});
				}
			);

			it.for(["has", "not_has"])(
				"accepts %s in --add-rule-json",
				async (operator, { expect }) => {
					mockGet("apps/app-1/flags/f", existingFlag);
					const body = captureBody("put", "apps/app-1/flags/f", { key: "f" });
					await runWrangler(
						`flagship flags update app-1 f --add-rule-json '{"serve_variation":"off","conditions":[{"attribute":"ids","operator":"${operator}","value":7}]}'`
					);
					await expect(body).resolves.toMatchObject({
						rules: [
							{ priority: 1, serve_variation: "on" },
							{
								priority: 2,
								serve_variation: "off",
								conditions: [{ attribute: "ids", operator, value: 7 }],
							},
						],
					});
				}
			);

			it.for(["has", "not_has"])(
				"accepts %s in flags rules update --when",
				async (operator, { expect }) => {
					mockGet("apps/app-1/flags/f", existingFlag);
					const body = captureBody("put", "apps/app-1/flags/f", { key: "f" });
					await runWrangler(
						`flagship flags rules update app-1 f --priority 1 --when "tags ${operator} beta"`
					);
					await expect(body).resolves.toMatchObject({
						rules: [
							{
								priority: 1,
								serve_variation: "on",
								conditions: [{ attribute: "tags", operator, value: "beta" }],
							},
						],
					});
				}
			);

			it.for(["has", "not_has"])(
				"rejects an array value for %s in --rule-json",
				async (operator, { expect }) => {
					await expect(
						runWrangler(
							`${create} --rule-json '{"serve_variation":"on","conditions":[{"attribute":"tags","operator":"${operator}","value":["a","b"]}]}'`
						)
					).rejects.toThrow(
						new RegExp(`not null, an array or an object\\) for ${operator}\\.`)
					);
				}
			);

			it.for(["has", "not_has"])(
				"rejects a null value for %s in --rule-json",
				async (operator, { expect }) => {
					await expect(
						runWrangler(
							`${create} --rule-json '{"serve_variation":"on","conditions":[{"attribute":"tags","operator":"${operator}","value":null}]}'`
						)
					).rejects.toThrow(/not null, an array or an object/);
				}
			);

			it("rejects an object value for has in --add-rule-json", async ({
				expect,
			}) => {
				mockGet("apps/app-1/flags/f", existingFlag);
				await expect(
					runWrangler(
						`flagship flags update app-1 f --add-rule-json '{"serve_variation":"on","conditions":[{"attribute":"tags","operator":"has","value":{"a":1}}]}'`
					)
				).rejects.toThrow(/not null, an array or an object/);
			});

			it("rejects an invalid has value nested in a logical group", async ({
				expect,
			}) => {
				await expect(
					runWrangler(
						`${create} --rule-json '{"serve_variation":"on","conditions":[{"logical_operator":"AND","clauses":[{"attribute":"a","operator":"equals","value":1},{"logical_operator":"OR","clauses":[{"attribute":"tags","operator":"not_has","value":["x"]}]}]}]}'`
					)
				).rejects.toThrow(/not null, an array or an object\) for not_has/);
			});

			it("treats null as a string in the shorthand but rejects JSON null", async ({
				expect,
			}) => {
				const body = captureBody("post", "apps/app-1/flags", { key: "f" });
				await runWrangler(`${create} --rule "serve=on; when=tags has null"`);
				await expect(body).resolves.toMatchObject({
					rules: [
						{
							conditions: [
								{ attribute: "tags", operator: "has", value: "null" },
							],
						},
					],
				});
				await expect(
					runWrangler(
						`${create} --rule-json '{"serve_variation":"on","conditions":[{"attribute":"tags","operator":"has","value":null}]}'`
					)
				).rejects.toThrow(/not null, an array or an object/);
			});

			it.for([
				["tags has '[a]'", "'", "[a]"],
				["tags not_has '{a}'", "'", "{a}"],
				['tags has "[a,b]"', '"', "[a,b]"],
				['tags not_has "{}"', '"', "{}"],
			])(
				"keeps a quoted bracket value as a string: %s",
				async ([condition, quote, value], { expect }) => {
					const body = captureBody("post", "apps/app-1/flags", { key: "f" });
					const outer = quote === "'" ? '"' : "'";
					await runWrangler(
						`${create} --rule ${outer}serve=on; when=${condition}${outer}`
					);
					await expect(body).resolves.toMatchObject({
						rules: [{ conditions: [{ attribute: "tags", value }] }],
					});
				}
			);

			it.for([
				"tags has [a,b]",
				"tags not_has [1,2]",
				'tags has ["a","b"]',
				'tags has {"a":1}',
				"a has {}",
				"a not_has {a",
			])(
				"rejects the list or object shorthand %s",
				async (condition, { expect }) => {
					await expect(
						runWrangler(`${create} --rule '${`serve=on; when=${condition}`}'`)
					).rejects.toThrow(/Expected a single value, not a list or object/);
				}
			);

			it("still requires an array for in and not_in", async ({ expect }) => {
				await expect(
					runWrangler(
						`${create} --rule-json '{"serve_variation":"on","conditions":[{"attribute":"tags","operator":"in","value":"a"}]}'`
					)
				).rejects.toThrow(/to be an array for in/);
				await expect(
					runWrangler(`${create} --rule "serve=on; when=tags not_in a"`)
				).rejects.toThrow(/Expected a bracketed list/);
			});

			it("lists has and not_has in the unknown operator errors", async ({
				expect,
			}) => {
				await expect(
					runWrangler(
						`${create} --rule-json '{"serve_variation":"on","conditions":[{"attribute":"tags","operator":"bogus","value":"a"}]}'`
					)
				).rejects.toThrow(/ends_with, in, not_in, has, not_has\./);
				await expect(
					runWrangler(`${create} --rule "serve=on; when=tags bogus a"`)
				).rejects.toThrow(/ends_with, in, not_in, has, not_has\./);
			});
		});
	});

	describe("split validation", () => {
		it("rejects duplicate split weights", async ({ expect }) => {
			mockGet("apps/app-1/flags/model", {
				key: "model",
				enabled: true,
				default_variation: "a",
				variations: { a: "1", b: "2" },
				rules: [],
			});
			await expect(
				runWrangler("flagship flags split app-1 model -w a=10 -w a=90")
			).rejects.toThrow(/Duplicate weight for variation "a"/);
		});

		it("rejects a non-finite split weight", async ({ expect }) => {
			mockGet("apps/app-1/flags/model", {
				key: "model",
				enabled: true,
				default_variation: "a",
				variations: { a: "1", b: "2" },
				rules: [],
			});
			await expect(
				runWrangler("flagship flags split app-1 model -w a=Infinity -w b=10")
			).rejects.toThrow(/non-negative finite number/);
		});
	});

	describe("incremental rule editing", () => {
		it("appends a rule with --add-rule, keeping existing rules", async ({
			expect,
		}) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [{ priority: 1, serve_variation: "on", conditions: [] }],
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
			});
			await runWrangler(
				`flagship flags update app-1 new-ui --add-rule "serve=off; when=plan equals free"`
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{ priority: 1, serve_variation: "on" },
					{
						priority: 2,
						serve_variation: "off",
						conditions: [
							{ attribute: "plan", operator: "equals", value: "free" },
						],
					},
				],
			});
		});

		it("rejects replacing and appending rules in the same command", async ({
			expect,
		}) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [],
			});
			await expect(
				runWrangler(
					`flagship flags update app-1 new-ui --rule "serve=on; when=plan equals pro" --add-rule "serve=off; when=plan equals free"`
				)
			).rejects.toThrow(/Cannot replace rules .* and append rules/);
		});

		it("lists rules for a flag", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [
					{
						priority: 1,
						serve_variation: "on",
						conditions: [
							{ attribute: "plan", operator: "equals", value: "pro" },
						],
						rollout: { percentage: 25, attribute: "user_id" },
					},
				],
			});
			await runWrangler("flagship flags rules list app-1 new-ui");
			expect(std.out).toContain("priority");
			expect(std.out).toContain("25%@user_id");
			expect(std.out).toContain("plan equals");
		});

		it("lists rules that use has and not_has", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [
					{
						priority: 1,
						serve_variation: "on",
						conditions: [
							{ attribute: "tags", operator: "has", value: "beta" },
							{ attribute: "tags", operator: "not_has", value: "internal" },
						],
					},
				],
			});
			await runWrangler("flagship flags rules list app-1 new-ui");
			expect(std.out).toContain('tags has "beta" AND tags not_has "internal"');
		});

		it("updates one rule rollout by priority", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [
					{
						priority: 1,
						serve_variation: "on",
						conditions: [],
						rollout: { percentage: 25, attribute: "user_id" },
					},
					{ priority: 2, serve_variation: "off", conditions: [] },
				],
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
			});
			await runWrangler(
				"flagship flags rules update app-1 new-ui --priority 1 --rollout 50%@user_id"
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{
						priority: 1,
						serve_variation: "on",
						rollout: { percentage: 50, attribute: "user_id" },
					},
					{ priority: 2, serve_variation: "off" },
				],
			});
		});

		describe("case_sensitive", () => {
			const insensitiveRule = {
				priority: 1,
				serve_variation: "on",
				conditions: [
					{
						attribute: "plan",
						operator: "equals",
						value: "Pro",
						case_sensitive: false,
					},
				],
			};
			const nestedInsensitiveRule = {
				priority: 2,
				serve_variation: "off",
				conditions: [
					{
						logical_operator: "OR",
						clauses: [
							{
								attribute: "country",
								operator: "in",
								value: ["US", "CA"],
								case_sensitive: false,
							},
							{
								attribute: "email",
								operator: "ends_with",
								value: "@Example.com",
								case_sensitive: true,
							},
							{ attribute: "tier", operator: "equals", value: "Gold" },
						],
					},
				],
			};
			const plainRule = { priority: 1, serve_variation: "off", conditions: [] };
			const flagWithRules = (rules: unknown[], enabled = true) => ({
				key: "new-ui",
				enabled,
				default_variation: "off",
				variations: { on: true, off: false },
				rules,
			});
			function captureUpdate() {
				return captureBody("put", "apps/app-1/flags/new-ui", {
					key: "new-ui",
				}) as Promise<{ rules: Array<Record<string, unknown>> }>;
			}
			// Runs a command and returns only the output it produced, without the
			// banner.
			async function outputOf(command: string): Promise<string> {
				const before = std.out.length;
				await runWrangler(command);
				return std.out.slice(before).replace(/^[\s\S]*?─+\n/, "");
			}

			it("keeps case_sensitive on untouched rules when appending a rule", async ({
				expect,
			}) => {
				mockGet("apps/app-1/flags/new-ui", flagWithRules([insensitiveRule]));
				const body = captureUpdate();
				await runWrangler(
					`flagship flags update app-1 new-ui --add-rule "serve=off; when=plan equals free"`
				);
				const sent = await body;
				expect(sent.rules).toHaveLength(2);
				expect(sent.rules[0]).toEqual(insensitiveRule);
				expect(JSON.stringify(sent.rules[1])).not.toContain("case_sensitive");
			});

			it("keeps condition case_sensitive when updating other parts of the rule", async ({
				expect,
			}) => {
				mockGet("apps/app-1/flags/new-ui", flagWithRules([insensitiveRule]));
				const body = captureUpdate();
				await runWrangler(
					"flagship flags rules update app-1 new-ui --priority 1 --serve off --rollout 25%"
				);
				await expect(body).resolves.toMatchObject({
					rules: [
						{
							priority: 1,
							serve_variation: "off",
							rollout: { percentage: 25 },
							conditions: insensitiveRule.conditions,
						},
					],
				});
			});

			it("replaces the conditions, and their case_sensitive, with --when", async ({
				expect,
			}) => {
				mockGet("apps/app-1/flags/new-ui", flagWithRules([insensitiveRule]));
				const body = captureUpdate();
				await runWrangler(
					`flagship flags rules update app-1 new-ui --priority 1 --when "plan equals team"`
				);
				const { rules } = await body;
				expect(rules[0].conditions).toEqual([
					{ attribute: "plan", operator: "equals", value: "team" },
				]);
			});

			it("keeps case_sensitive when deleting another rule", async ({
				expect,
			}) => {
				mockGet(
					"apps/app-1/flags/new-ui",
					flagWithRules([insensitiveRule, { ...plainRule, priority: 2 }])
				);
				const body = captureUpdate();
				await runWrangler(
					"flagship flags rules delete app-1 new-ui --priority 2"
				);
				expect((await body).rules).toEqual([insensitiveRule]);
			});

			it("keeps case_sensitive on a rule that is renumbered after a delete", async ({
				expect,
			}) => {
				mockGet(
					"apps/app-1/flags/new-ui",
					flagWithRules([plainRule, { ...insensitiveRule, priority: 2 }])
				);
				const body = captureUpdate();
				await runWrangler(
					"flagship flags rules delete app-1 new-ui --priority 1"
				);
				expect((await body).rules).toEqual([
					{ ...insensitiveRule, priority: 1 },
				]);
			});

			it("keeps case_sensitive when reordering rules", async ({ expect }) => {
				mockGet(
					"apps/app-1/flags/new-ui",
					flagWithRules([insensitiveRule, { ...plainRule, priority: 2 }])
				);
				const body = captureUpdate();
				await runWrangler(
					"flagship flags rules reorder app-1 new-ui --order 2,1"
				);
				expect((await body).rules).toEqual([
					{ ...plainRule, priority: 1 },
					{ ...insensitiveRule, priority: 2 },
				]);
			});

			describe("rollout", () => {
				const percentageRule = {
					priority: 2,
					serve_variation: "on",
					conditions: [],
					rollout: { percentage: 25, attribute: "user_id" },
				};

				it("keeps case_sensitive when appending a rollout", async ({
					expect,
				}) => {
					mockGet("apps/app-1/flags/new-ui", flagWithRules([insensitiveRule]));
					const body = captureUpdate();
					await runWrangler(
						"flagship flags rollout app-1 new-ui --to on --percentage 25"
					);
					const { rules } = await body;
					expect(rules).toHaveLength(2);
					expect(rules[0]).toEqual(insensitiveRule);
				});

				it("keeps case_sensitive when updating a percentage rule in place", async ({
					expect,
				}) => {
					mockGet(
						"apps/app-1/flags/new-ui",
						flagWithRules([insensitiveRule, percentageRule])
					);
					const body = captureUpdate();
					await runWrangler(
						"flagship flags rollout app-1 new-ui --to on --percentage 50"
					);
					expect((await body).rules).toEqual([
						insensitiveRule,
						{
							...percentageRule,
							rollout: { percentage: 50, attribute: "user_id" },
						},
					]);
				});

				it("keeps case_sensitive on remaining rules when removing the rollout", async ({
					expect,
				}) => {
					mockGet(
						"apps/app-1/flags/new-ui",
						flagWithRules([insensitiveRule, percentageRule])
					);
					const body = captureUpdate();
					await runWrangler(
						"flagship flags rollout app-1 new-ui --to on --percentage 0"
					);
					expect((await body).rules).toEqual([insensitiveRule]);
				});
			});

			it("keeps case_sensitive on targeting rules when splitting", async ({
				expect,
			}) => {
				mockGet("apps/app-1/flags/new-ui", flagWithRules([insensitiveRule]));
				const body = captureUpdate();
				await runWrangler(
					"flagship flags split app-1 new-ui --by user_id -w on=50 -w off=50"
				);
				const { rules } = await body;
				expect(rules).toHaveLength(3);
				expect(rules[0]).toEqual(insensitiveRule);
			});

			for (const [name, command, enabled] of [
				["enable", "flagship flags enable app-1 new-ui", false],
				["disable", "flagship flags disable app-1 new-ui", true],
				["set", "flagship flags set app-1 new-ui --variation=on", true],
			] as const) {
				it(`keeps rules unchanged on ${name}`, async ({ expect }) => {
					const rules = [insensitiveRule, nestedInsensitiveRule];
					mockGet("apps/app-1/flags/new-ui", flagWithRules(rules, enabled));
					const body = captureUpdate();
					await runWrangler(command);
					expect((await body).rules).toEqual(rules);
				});
			}

			it("marks case-insensitive conditions in flags get", async ({
				expect,
			}) => {
				mockGet("apps/app-1/flags/new-ui", flagWithRules([insensitiveRule]));
				const output = await outputOf("flagship flags get app-1 new-ui");
				const lines = output.split("\n");
				expect(lines).toContain(
					'    1. serve "on" when plan equals "Pro" (case-insensitive)'
				);
			});

			it("marks only the case-insensitive conditions in nested groups", async ({
				expect,
			}) => {
				const nested = flagWithRules([
					{ ...nestedInsensitiveRule, priority: 1 },
				]);
				mockGet("apps/app-1/flags/new-ui", nested);
				const list = await outputOf("flagship flags rules list app-1 new-ui");
				expect(list).toContain(
					'(country in ["US","CA"] (case-insensitive) OR email ends_with "@Example.com" OR tier equals "Gold")'
				);
				expect(list.match(/case-insensitive/g)).toHaveLength(1);
				mockGet("apps/app-1/flags/new-ui", nested);
				const get = await outputOf("flagship flags get app-1 new-ui");
				expect(get.match(/case-insensitive/g)).toHaveLength(1);
			});

			it("marks case-insensitive conditions in rules list", async ({
				expect,
			}) => {
				mockGet(
					"apps/app-1/flags/new-ui",
					flagWithRules([insensitiveRule, { ...plainRule, priority: 2 }])
				);
				const output = await outputOf("flagship flags rules list app-1 new-ui");
				expect(output).toContain('plan equals "Pro" (case-insensitive)');
				expect(output.match(/case-insensitive/g)).toHaveLength(1);
			});

			it("includes case_sensitive in rules list --json", async ({ expect }) => {
				mockGet("apps/app-1/flags/new-ui", flagWithRules([insensitiveRule]));
				const output = await outputOf(
					"flagship flags rules list app-1 new-ui --json"
				);
				expect(JSON.parse(output)).toEqual([insensitiveRule]);
			});

			describe("when absent or true", () => {
				const absent = {
					...insensitiveRule,
					conditions: [{ attribute: "plan", operator: "equals", value: "Pro" }],
				};
				const explicitTrue = {
					...absent,
					conditions: [
						{
							attribute: "plan",
							operator: "equals",
							value: "Pro",
							case_sensitive: true,
						},
					],
				};

				it("renders flags get the same as a rule without the field", async ({
					expect,
				}) => {
					mockGet("apps/app-1/flags/new-ui", flagWithRules([absent]));
					const withoutField = await outputOf(
						"flagship flags get app-1 new-ui"
					);
					mockGet("apps/app-1/flags/new-ui", flagWithRules([explicitTrue]));
					const withTrue = await outputOf("flagship flags get app-1 new-ui");
					expect(withTrue).toEqual(withoutField);
					expect(withoutField).toMatchInlineSnapshot(`
						"🚩 new-ui  [boolean]  ● enabled

						  VARIATIONS
						    on   true
						    off  false  default

						  RULES
						    1. serve "on" when plan equals "Pro""
					`);
				});

				it("renders rules list the same as a rule without the field", async ({
					expect,
				}) => {
					mockGet("apps/app-1/flags/new-ui", flagWithRules([absent]));
					const withoutField = await outputOf(
						"flagship flags rules list app-1 new-ui"
					);
					mockGet("apps/app-1/flags/new-ui", flagWithRules([explicitTrue]));
					const withTrue = await outputOf(
						"flagship flags rules list app-1 new-ui"
					);
					expect(withTrue).toEqual(withoutField);
					expect(withoutField).toMatchInlineSnapshot(`
						"┌─┬─┬─┬─┐
						│ priority │ serve │ rollout │ when │
						├─┼─┼─┼─┤
						│ 1 │ on │ │ plan equals "Pro" │
						└─┴─┴─┴─┘"
					`);
				});
			});
		});

		it("deletes one rule by priority", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [
					{ priority: 1, serve_variation: "on", conditions: [] },
					{ priority: 2, serve_variation: "off", conditions: [] },
				],
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
			});
			await runWrangler(
				"flagship flags rules delete app-1 new-ui --priority 2"
			);
			await expect(body).resolves.toMatchObject({
				rules: [{ priority: 1, serve_variation: "on" }],
			});
		});

		it("renumbers rules after deleting a middle priority", async ({
			expect,
		}) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false, beta: true },
				rules: [
					{ priority: 1, serve_variation: "on", conditions: [] },
					{ priority: 2, serve_variation: "off", conditions: [] },
					{ priority: 3, serve_variation: "beta", conditions: [] },
				],
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
			});
			await runWrangler(
				"flagship flags rules delete app-1 new-ui --priority 2"
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{ priority: 1, serve_variation: "on" },
					{ priority: 2, serve_variation: "beta" },
				],
			});
		});

		it("reorders rules by existing priority", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [
					{ priority: 1, serve_variation: "on", conditions: [] },
					{ priority: 2, serve_variation: "off", conditions: [] },
				],
			});
			const body = captureBody("put", "apps/app-1/flags/new-ui", {
				key: "new-ui",
			});
			await runWrangler(
				"flagship flags rules reorder app-1 new-ui --order 2,1"
			);
			await expect(body).resolves.toMatchObject({
				rules: [
					{ priority: 1, serve_variation: "off" },
					{ priority: 2, serve_variation: "on" },
				],
			});
		});

		it("rejects invalid reorder entries", async ({ expect }) => {
			mockGet("apps/app-1/flags/new-ui", {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [
					{ priority: 1, serve_variation: "on", conditions: [] },
					{ priority: 2, serve_variation: "off", conditions: [] },
				],
			});
			await expect(
				runWrangler("flagship flags rules reorder app-1 new-ui --order 1,wat,2")
			).rejects.toThrow(/Invalid --order/);
		});

		it("rejects duplicate and extra reorder priorities", async ({ expect }) => {
			const flag = {
				key: "new-ui",
				enabled: true,
				default_variation: "off",
				variations: { on: true, off: false },
				rules: [
					{ priority: 1, serve_variation: "on", conditions: [] },
					{ priority: 2, serve_variation: "off", conditions: [] },
				],
			};
			mockGet("apps/app-1/flags/new-ui", flag);
			await expect(
				runWrangler("flagship flags rules reorder app-1 new-ui --order 1,2,1")
			).rejects.toThrow(/must contain each existing rule priority/);

			mockGet("apps/app-1/flags/new-ui", flag);
			await expect(
				runWrangler("flagship flags rules reorder app-1 new-ui --order 1,2,3")
			).rejects.toThrow(/must contain each existing rule priority/);
		});
	});

	describe("pagination", () => {
		it("allows --limit without treating default --all=false as a conflict", async ({
			expect,
		}) => {
			mockGet(
				"apps/app-1/flags/new-ui/changelog",
				[
					{
						flag_key: "new-ui",
						event: "create",
						after: { updated_by: "a@b.c" },
					},
				],
				{ count: 1, cursor: null }
			);
			await runWrangler("flagship flags changelog app-1 new-ui --limit 3");
			expect(std.out).toContain("create");
		});

		it("rejects --all with explicit pagination options", async ({ expect }) => {
			await expect(
				runWrangler("flagship flags changelog app-1 new-ui --all --limit 3")
			).rejects.toThrow(/Cannot use --all together with --limit/);
		});

		it("rejects invalid pagination limits", async ({ expect }) => {
			await expect(
				runWrangler("flagship flags list app-1 --limit 0")
			).rejects.toThrow(/Invalid --limit/);
			await expect(
				runWrangler("flagship flags changelog app-1 new-ui --limit 201")
			).rejects.toThrow(/Invalid --limit/);
		});

		it("follows the cursor with --all when listing flags", async ({
			expect,
		}) => {
			mockPaged("apps/app-1/flags", [
				{
					items: [
						{ key: "a", enabled: true, default_variation: "off", rules: [] },
					],
					cursor: "page-2",
				},
				{
					items: [
						{ key: "b", enabled: true, default_variation: "off", rules: [] },
					],
					cursor: null,
				},
			]);
			await runWrangler("flagship flags list app-1 --all");
			expect(std.out).toContain("a");
			expect(std.out).toContain("b");
			expect(std.out).not.toContain("Next cursor");
		});

		it("follows the cursor with --all when reading the changelog", async ({
			expect,
		}) => {
			mockPaged("apps/app-1/flags/new-ui/changelog", [
				{
					items: [
						{
							flag_key: "new-ui",
							event: "create",
							after: { updated_by: "a@b.c" },
						},
					],
					cursor: "page-2",
				},
				{
					items: [
						{
							flag_key: "new-ui",
							event: "delete",
							after: { updated_by: "d@e.f" },
						},
					],
					cursor: null,
				},
			]);
			await runWrangler("flagship flags changelog app-1 new-ui --all");
			expect(std.out).toContain("create");
			expect(std.out).toContain("delete");
			expect(std.out).not.toContain("Next cursor");
		});
	});

	describe("flags pull", () => {
		const REMOTE_FLAG = {
			key: "new-ui",
			type: "boolean",
			enabled: true,
			default_variation: "off",
			variations: { on: true, off: false },
			rules: [
				{
					priority: 1,
					conditions: [],
					serve_variation: "on",
					rollout: { percentage: 50 },
				},
			],
			metadata: { owner: "growth" },
		};

		beforeEach(() => writeWranglerConfig());

		it("writes remote flags and the account tag into the local store", async ({
			expect,
		}) => {
			mockGet("apps/app-1/flags", [REMOTE_FLAG], { count: 1, cursor: null });

			await runWrangler("flagship flags pull app-1");

			const { accountTag, flags } = await readLocalState();
			expect(accountTag).toBe("some-account-id");
			expect(flags).toEqual([
				expect.objectContaining({
					key: "new-ui",
					enabled: true,
					default_variation: "off",
					rules: REMOTE_FLAG.rules,
					metadata: REMOTE_FLAG.metadata,
				}),
			]);
			expect(std.out).toContain("Pulled 1 flag from app-1");
		});

		it("keeps case_sensitive on pulled rules", async ({ expect }) => {
			const rules = [
				{
					priority: 1,
					conditions: [
						{
							attribute: "plan",
							operator: "equals",
							value: "Pro",
							case_sensitive: false,
						},
					],
					serve_variation: "on",
				},
			];
			mockGet("apps/app-1/flags", [{ ...REMOTE_FLAG, rules }], {
				count: 1,
				cursor: null,
			});

			await runWrangler("flagship flags pull app-1");

			const { flags } = await readLocalState();
			expect(flags[0].rules).toEqual(rules);
		});

		it("leaves local-only flags untouched and reports them", async ({
			expect,
		}) => {
			await usingLocalFlagshipAPI(
				undefined,
				readConfig({}),
				"app-1",
				async (admin) => {
					await admin.putFlag({
						key: "local_only",
						enabled: true,
						default_variation: "off",
						variations: { on: true, off: false },
						rules: [],
					});
				}
			);
			mockGet("apps/app-1/flags", [REMOTE_FLAG], { count: 1, cursor: null });

			await runWrangler("flagship flags pull app-1");

			const { flags } = await readLocalState();
			expect(flags.map((flag) => flag.key)).toEqual(["local_only", "new-ui"]);
			expect(std.out).toContain("Left 1 local-only flag untouched: local_only");
		});

		it("rejects local access while the project's dev session is running", async ({
			expect,
		}) => {
			const config = readConfig({});
			const workerName = config.name ?? "worker";
			const registryPath = getRegistryPath();
			await fs.mkdir(registryPath, { recursive: true });
			await fs.writeFile(nodePath.join(registryPath, workerName), "{}");

			await expect(
				usingLocalFlagshipAPI(undefined, config, "app-1", async () => undefined)
			).rejects.toThrow(
				`Cannot use local Flagship commands while a dev session for '${workerName}' is running. Stop the dev session and retry.`
			);
		});

		it.for(["relative", "absolute"])(
			"rejects local Flagship access while a dev session uses a %s canonical registry override",
			async (kind, { expect }) => {
				const registryPath = nodePath.resolve("shared-registry");
				vi.stubEnv(
					"WRANGLER_REGISTRY_PATH",
					nodePath.resolve("legacy-registry")
				);
				vi.stubEnv(
					"CLOUDFLARE_DEV_REGISTRY_PATH",
					kind === "relative" ? "shared-registry" : registryPath
				);
				const config = readConfig({});
				const workerName = config.name ?? "worker";
				const mf = new Miniflare(
					convertV4MiniflareOptions({
						name: workerName,
						modules: true,
						script:
							'export default { fetch() { return new Response("ok"); } };',
						unsafeDevRegistryPath: getRegistryPath(),
					})
				);
				try {
					await mf.ready;
					expect(await fs.readdir(registryPath)).toContain(workerName);
					const callback = vi.fn(async () => undefined);
					await expect(
						usingLocalFlagshipAPI(undefined, config, "app-1", callback)
					).rejects.toThrow(
						`Cannot use local Flagship commands while a dev session for '${workerName}' is running. Stop the dev session and retry.`
					);
					expect(callback).not.toHaveBeenCalled();
				} finally {
					await mf.dispose();
				}
			}
		);

		it("writes where a dev session reads, under a different binding name", async ({
			expect,
		}) => {
			mockGet("apps/app-1/flags", [REMOTE_FLAG], { count: 1, cursor: null });
			await runWrangler("flagship flags pull app-1");

			const persist = getLocalPersistencePath(undefined, readConfig({}));
			const mf = new Miniflare(
				convertV4MiniflareOptions({
					script:
						'addEventListener("fetch", (e) => e.respondWith(new Response(null, { status: 404 })))',
					resourcePersistencePath: getDefaultPersistRoot(persist),
					flagship: { MY_FLAGS: { app_id: "app-1" } },
				})
			);
			try {
				const admin = (await mf.getFlagshipBindingAPI("MY_FLAGS"))();
				expect((await admin.listFlags()).map((flag) => flag.key)).toEqual([
					"new-ui",
				]);
				expect(await admin.getAccountTag()).toBe("some-account-id");

				expect(
					await admin.evaluateFlag("new-ui", { targetingKey: "3" })
				).toMatchObject({ value: true, reason: "SPLIT" });
				expect(
					await admin.evaluateFlag("new-ui", { targetingKey: "1" })
				).toMatchObject({ value: false, reason: "DEFAULT" });
			} finally {
				await mf.dispose();
			}
		});

		it("follows pagination and emits JSON on --json", async ({ expect }) => {
			mockPaged("apps/app-1/flags", [
				{ items: [REMOTE_FLAG], cursor: "next" },
				{ items: [{ ...REMOTE_FLAG, key: "second" }], cursor: null },
			]);

			await runWrangler("flagship flags pull app-1 --json");

			expect(JSON.parse(std.out)).toEqual({
				appId: "app-1",
				pulled: ["new-ui", "second"],
				localOnly: [],
			});
			const { flags } = await readLocalState();
			expect(flags.map((flag) => flag.key)).toEqual(["new-ui", "second"]);
		});
	});

	describe("--local", () => {
		beforeEach(() => writeWranglerConfig());

		it("creates, lists, gets and deletes without touching the network", async ({
			expect,
		}) => {
			await runWrangler(
				"flagship flags create app-1 new-ui --type boolean --local"
			);
			expect(std.out).toContain("Created flag");
			expect(await readLocalState()).toMatchObject({
				accountTag: null,
				flags: [{ key: "new-ui" }],
			});

			await runWrangler("flagship flags list app-1 --local");
			expect(std.out).toContain("new-ui");

			await runWrangler("flagship flags get app-1 new-ui --json --local");
			expect(std.out).toContain('"key": "new-ui"');

			await runWrangler("flagship flags delete app-1 new-ui --force --local");
			expect((await readLocalState()).flags).toEqual([]);
		});

		it("round-trips a rollout through update and evaluate", async ({
			expect,
		}) => {
			await runWrangler(
				"flagship flags create app-1 new-ui --type boolean --local"
			);
			await runWrangler(
				"flagship flags rollout app-1 new-ui --to on --percentage 100 --local"
			);

			await runWrangler(
				"flagship flags evaluate app-1 new-ui --targeting-key user-1 --local"
			);
			expect(std.out).toContain("TARGETING_MATCH");
			expect(std.out).toContain("true");
		});

		it("keeps targeting rules when rolling out and evaluates them first", async ({
			expect,
		}) => {
			await runWrangler(
				`flagship flags create app-1 new-ui -V on=true -V off=false --default off --rule "priority=1; serve=on; when=plan equals pro" --local`
			);
			await runWrangler(
				"flagship flags rollout app-1 new-ui --to on --percentage 0 --local"
			);
			await runWrangler(
				"flagship flags rollout app-1 new-ui --to off --percentage 100 --by user_id --local"
			);

			const { flags } = await readLocalState();
			expect(flags[0].rules).toMatchObject([
				{ priority: 1, serve_variation: "on" },
				{
					priority: 2,
					conditions: [],
					serve_variation: "off",
					rollout: { percentage: 100, attribute: "user_id" },
				},
			]);

			await runWrangler(
				"flagship flags evaluate app-1 new-ui --context plan=pro --targeting-key user-1 --json --local"
			);
			expect(std.out).toContain('"value": true');
			expect(std.out).toContain("TARGETING_MATCH");
		});

		it("keeps targeting rules when splitting and evaluates them first", async ({
			expect,
		}) => {
			await runWrangler(
				`flagship flags create app-1 new-ui -V on=true -V off=false --default off --rule "priority=1; serve=on; when=plan equals pro" --local`
			);
			await runWrangler(
				"flagship flags split app-1 new-ui --by user_id -w off=50 -w on=50 --local"
			);

			const { flags } = await readLocalState();
			expect(flags[0].rules).toMatchObject([
				{ priority: 1, serve_variation: "on" },
				{
					priority: 2,
					conditions: [],
					serve_variation: "off",
					rollout: { percentage: 50, attribute: "user_id" },
				},
				{
					priority: 3,
					conditions: [],
					serve_variation: "on",
					rollout: { percentage: 100, attribute: "user_id" },
				},
			]);

			await runWrangler(
				"flagship flags evaluate app-1 new-ui --context plan=pro --targeting-key user-1 --json --local"
			);
			expect(std.out).toContain('"value": true');
			expect(std.out).toContain("TARGETING_MATCH");
		});

		it("reports local failures as user errors without falling back", async ({
			expect,
		}) => {
			const error = await runWrangler(
				"flagship flags get app-1 absent --local"
			).catch((cause: unknown) => cause);
			expect(error).toBeInstanceOf(UserError);
			expect(error).toHaveProperty("message", "Flag 'absent' not found");

			await runWrangler(
				"flagship flags create app-1 new-ui --type boolean --local"
			);
			await expect(
				runWrangler("flagship flags create app-1 new-ui --type boolean --local")
			).rejects.toThrow(UserError);
		});

		it("rejects --cursor, which the local store cannot honour", async ({
			expect,
		}) => {
			await expect(
				runWrangler("flagship flags list app-1 --cursor abc --local")
			).rejects.toThrow("The local flag store is not paginated");
		});

		it("rejects --persist-to without --local", async ({ expect }) => {
			await expect(
				runWrangler("flagship flags list app-1 --persist-to /tmp/flags")
			).rejects.toThrow("Cannot use --persist-to without --local");
		});
	});

	describe("app id is required", () => {
		it("requires an app id for flags list", async ({ expect }) => {
			await expect(runWrangler("flagship flags list")).rejects.toThrow(
				"Not enough non-option arguments: got 0, need at least 1"
			);
		});

		it("requires an app id for apps get", async ({ expect }) => {
			await expect(runWrangler("flagship apps get")).rejects.toThrow(
				"Not enough non-option arguments: got 0, need at least 1"
			);
		});
	});
});
