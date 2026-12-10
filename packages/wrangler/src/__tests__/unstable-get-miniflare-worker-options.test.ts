import {
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { describe, it } from "vitest";
import { unstable_getMiniflareWorkerOptions } from "../api";

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

describe("unstable_getMiniflareWorkerOptions", () => {
	runInTempDir();

	it("preserves UDP connect handlers", ({ expect }) => {
		writeWranglerConfig(
			{
				name: "test-worker",
				main: "./index.js",
				compatibility_date: "2026-09-21",
				compatibility_flags: ["experimental"],
				connect: [
					{
						protocol: "udp",
						port: 9000,
						address: "::1",
						idle_timeout_ms: 1_000,
						max_pending_bytes: 65_536,
					},
				],
			},
			"./wrangler.json"
		);

		const { workerOptions } =
			unstable_getMiniflareWorkerOptions("./wrangler.json");

		expect(workerOptions.connectHandlers).toEqual([
			{
				protocol: "udp",
				port: 9000,
				address: "::1",
				idleTimeoutMs: 1_000,
				maxPendingBytes: 65_536,
			},
		]);
	});

	describe("zone derivation (used for the outbound CF-Worker header)", () => {
		it("derives the zone from a single `route` string", ({ expect }) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					route: "https://example.com/api/*",
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			expect(workerOptions.zone).toBe("example.com");
		});

		it("uses the first entry in `routes`, preferring its `zone_name`", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					routes: [
						{ pattern: "foo.example.com/*", zone_name: "example.com" },
						"bar.example.com/*",
					],
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			// Per https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-worker
			// the `CF-Worker` header is the zone name that owns the Worker, not
			// the route pattern's hostname.
			expect(workerOptions.zone).toBe("example.com");
			// `/cdn-cgi/image/` source checks use the route's own hostname
			expect(workerOptions.routeHostname).toBe("foo.example.com");
		});

		it("falls back to the pattern hostname when `zone_name` is absent", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					routes: [{ pattern: "foo.example.com/*", zone_id: "abc123" }],
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			// Without `zone_name` or an account-scoped API lookup we can't
			// determine the parent zone locally, so the pattern hostname is
			// the closest approximation.
			expect(workerOptions.zone).toBe("foo.example.com");
		});

		it("uses `zone_name` for unparseable patterns like `*/*`", ({ expect }) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					routes: [{ pattern: "*/*", zone_name: "example.com" }],
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			expect(workerOptions.zone).toBe("example.com");
		});

		it("ignores `dev.host` (the `dev` config block is `wrangler dev`-only)", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					dev: {
						host: "ignored.example.com",
					},
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			expect(workerOptions.zone).toBeUndefined();
		});

		it("derives the zone from `routes` even when `dev.host` is also set", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					dev: {
						host: "ignored.example.com",
					},
					routes: [{ pattern: "foo.example.com/*", zone_name: "example.com" }],
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			expect(workerOptions.zone).toBe("example.com");
		});

		it("returns undefined when no routes are configured", ({ expect }) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			expect(workerOptions.zone).toBeUndefined();
		});
	});

	describe("Cloudflare Access local dev simulation (`ctx.access`)", () => {
		it("passes `access.dev` through to the Miniflare worker options", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					access: {
						dev: {
							aud: "my-app-aud-tag",
							identity: {
								email: "user@example.com",
								name: "Test User",
							},
						},
					},
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			// Without this, `ctx.access` resolves to `undefined` under
			// @cloudflare/vitest-plugin even though `wrangler dev` honours it.
			expect(workerOptions.access).toEqual({
				aud: "my-app-aud-tag",
				identity: {
					email: "user@example.com",
					name: "Test User",
				},
			});
		});

		it("leaves `access` undefined when no `access` config is present", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			expect(workerOptions.access).toBeUndefined();
		});
	});

	describe("Images URL transformations (`/cdn-cgi/image/`)", () => {
		it("passes `images.url_transformations` through without a binding", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					images: {
						url_transformations: {
							enabled: true,
							allowed_origins: ["*.example.com"],
						},
					},
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			expect(workerOptions.imageUrlTransformations).toEqual({
				enabled: true,
				allowedOrigins: ["*.example.com"],
			});
			expect(workerOptions.images).toBeUndefined();
		});

		it("does not inherit `url_transformations` in named environments", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					images: { url_transformations: { enabled: true } },
					env: { staging: { images: { binding: "IMAGES" } } },
				},
				"./wrangler.json"
			);
			const { workerOptions } = unstable_getMiniflareWorkerOptions(
				"./wrangler.json",
				"staging"
			);
			expect(workerOptions.imageUrlTransformations).toBeUndefined();
			expect(workerOptions.images).toEqual({
				binding: "IMAGES",
				remoteProxyConnectionString: undefined,
			});
		});

		it("keeps the Images binding alongside `url_transformations`", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					images: {
						binding: "IMAGES",
						url_transformations: { enabled: false },
					},
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			expect(workerOptions.imageUrlTransformations).toEqual({
				enabled: false,
				allowedOrigins: undefined,
			});
			expect(workerOptions.images).toEqual({
				binding: "IMAGES",
				remoteProxyConnectionString: undefined,
			});
		});
	});

	describe("cron triggers", () => {
		it("passes through exact cron strings from the selected environment", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					triggers: { crons: ["*/5 * * * *", " 0 17 * * SUN "] },
					env: {
						staging: {
							triggers: { crons: ["30 6 * * mon"] },
						},
					},
				},
				"./wrangler.json"
			);

			const base = unstable_getMiniflareWorkerOptions("./wrangler.json");
			const staging = unstable_getMiniflareWorkerOptions(
				"./wrangler.json",
				"staging"
			);

			expect(base.workerOptions.cronTriggers).toEqual([
				"*/5 * * * *",
				" 0 17 * * SUN ",
			]);
			expect(staging.workerOptions.cronTriggers).toEqual(["30 6 * * mon"]);
		});

		it.for([
			{ label: "missing", crons: undefined },
			{ label: "empty", crons: [] as string[] },
		])("passes through $label cron triggers", ({ crons }, { expect }) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					triggers: { crons },
				},
				"./wrangler.json"
			);

			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			expect(workerOptions.cronTriggers).toEqual(crons);
		});
	});

	describe("workflow bindings", () => {
		it("drops deploy-only workflow fields that the local runtime has no concept of", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "my-workflow",
							class_name: "MyWorkflow",
							limits: { steps: 5000 },
							schedules: "0 * * * *",
							default_retention: {
								success_retention: "3 days",
								error_retention: 86400000,
							},
							type: "example",
						},
					],
				},
				"./wrangler.json"
			);

			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");

			expect(workerOptions.workflows).toEqual({
				WORKFLOW: {
					name: "my-workflow",
					className: "MyWorkflow",
					scriptName: undefined,
					stepLimit: 5000,
				},
			});
		});

		it("surfaces configured workflow exports as workflowExports for the local runtime", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					exports: {
						GreetingWorkflow: { type: "workflow", name: "greeting" },
						BatchWorkflow: {
							type: "workflow",
							name: "batch",
							limits: { steps: 10 },
						},
					},
				},
				"./wrangler.json"
			);

			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");

			expect(workerOptions.workflowExports).toEqual({
				GreetingWorkflow: { name: "greeting" },
				BatchWorkflow: { name: "batch", stepLimit: 10 },
			});
		});
	});

	describe("typed services bindings with `dev.plugin`", () => {
		it("routes a typed service binding with `dev.plugin` to miniflare's unsafe-binding plugin pathway", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					services: [
						{
							binding: "ENTITLEMENTS",
							service: "edge-entitlements",
							entrypoint: "EntitlementsRPCService",
							// @ts-expect-error - cross_account_grant is internal-only and not in the public config types
							cross_account_grant: "entitlements-grant",
							dev: {
								plugin: {
									package: "@cloudflare/workers-toolbox-plugins",
									name: "entitlements",
								},
								options: {
									entitlements: [
										{
											key: "containers.enabled",
											targets: ["account"],
											type: "bool",
										},
									],
									mapping: { "*": { "containers.enabled": true } },
								},
							},
						},
					],
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");

			expect(
				asRecord(workerOptions.serviceBindings)?.ENTITLEMENTS
			).toBeUndefined();
			expect(workerOptions.unsafeBindings).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						name: "ENTITLEMENTS",
						type: "service",
						plugin: {
							package: "@cloudflare/workers-toolbox-plugins",
							name: "entitlements",
						},
						options: expect.objectContaining({
							service: "edge-entitlements",
							entrypoint: "EntitlementsRPCService",
							cross_account_grant: "entitlements-grant",
							entitlements: [
								{
									key: "containers.enabled",
									targets: ["account"],
									type: "bool",
								},
							],
							mapping: { "*": { "containers.enabled": true } },
						}),
					}),
				])
			);
		});

		it("leaves a typed service binding without `dev` on the regular service-binding pathway", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2024-10-04",
					services: [
						{
							binding: "MY_SERVICE",
							service: "real-service",
						},
					],
				},
				"./wrangler.json"
			);
			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			expect(asRecord(workerOptions.serviceBindings)?.MY_SERVICE).toBeDefined();
			expect(
				asArray(workerOptions.unsafeBindings).find(
					(b) => asRecord(b)?.name === "MY_SERVICE"
				)
			).toBeUndefined();
		});
	});

	describe("Durable Object-managed Containers", () => {
		it("returns named-image runtime options for Miniflare", ({ expect }) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2026-09-05",
					containers: [
						{
							name: "managed-container",
							scheduling_policy: "durable_object",
							images: {
								app: { dockerfile: "./Dockerfile" },
							},
						},
					],
					exports: {
						ManagedDO: {
							type: "durable-object",
							storage: "sqlite",
							container: "managed-container",
						},
					},
					durable_objects: {
						bindings: [{ name: "MANAGED", class_name: "ManagedDO" }],
					},
				},
				"./wrangler.json"
			);

			const { workerOptions } = unstable_getMiniflareWorkerOptions(
				"./wrangler.json",
				undefined,
				{
					containerBuildId: "build-id",
				}
			);
			const durableObject = asRecord(
				asRecord(workerOptions.durableObjects)?.MANAGED
			);
			const container = asRecord(durableObject?.container);
			const images = asArray(container?.images);
			expect(images).toEqual([
				{
					name: "app",
					image: expect.stringMatching(
						/^cloudflare-dev\/manageddo-app-[a-f0-9]{12}:build-id$/
					),
				},
			]);
			expect(container).not.toHaveProperty("imageName");

			expect(() =>
				unstable_getMiniflareWorkerOptions("./wrangler.json")
			).toThrow(
				/Build ID should be set when a Container image requires preparation/
			);

			// enableContainers: false skips image preparation and Container attachments.
			const disabled = unstable_getMiniflareWorkerOptions(
				"./wrangler.json",
				undefined,
				{ overrides: { enableContainers: false } }
			);
			const disabledDurableObject = asRecord(
				asRecord(disabled.workerOptions.durableObjects)?.MANAGED
			);
			expect(disabledDurableObject?.container).toBeUndefined();
		});

		it("attaches an empty Container configuration when no images are configured", ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./index.js",
					compatibility_date: "2026-09-05",
					containers: [
						{
							name: "managed-container",
							class_name: "ManagedDO",
							scheduling_policy: "durable_object",
						},
					],
					durable_objects: {
						bindings: [{ name: "MANAGED", class_name: "ManagedDO" }],
					},
					migrations: [{ tag: "v1", new_sqlite_classes: ["ManagedDO"] }],
				},
				"./wrangler.json"
			);

			const { workerOptions } =
				unstable_getMiniflareWorkerOptions("./wrangler.json");
			const durableObject = asRecord(
				asRecord(workerOptions.durableObjects)?.MANAGED
			);

			expect(durableObject?.container).toEqual({});
		});
	});
});
