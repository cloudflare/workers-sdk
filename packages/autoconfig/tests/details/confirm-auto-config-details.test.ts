import { NpmPackageManager } from "@cloudflare/workers-utils";
import { mockConsoleMethods } from "@cloudflare/workers-utils/test-helpers";
import { describe, test, vi } from "vitest";
import { confirmAutoConfigDetails } from "../../src/details";
import { Astro } from "../../src/frameworks/astro";
import { NextJs } from "../../src/frameworks/next";
import { Static } from "../../src/frameworks/static";
import { createMockContext } from "../helpers/mock-context";

describe("autoconfig details - confirmAutoConfigDetails()", () => {
	const std = mockConsoleMethods();

	describe("interactive mode", () => {
		test("no modifications applied", async ({ expect }) => {
			const noModifyContext = createMockContext({
				dialogs: {
					confirm: vi.fn().mockResolvedValue(false),
					prompt: vi.fn().mockResolvedValue(""),
					select: vi.fn().mockResolvedValue(""),
				},
			});
			const updatedAutoConfigDetails = await confirmAutoConfigDetails(
				{
					workerName: "worker-name",
					buildCommand: "npm run build",
					projectPath: "<PROJECT_PATH>",
					configured: false,
					framework: new Static({ id: "static", name: "Static" }),
					outputDir: "./public",
					packageManager: NpmPackageManager,
				},
				noModifyContext
			);

			expect(updatedAutoConfigDetails).toMatchInlineSnapshot(`
				{
				  "buildCommand": "npm run build",
				  "configured": false,
				  "framework": Static {
				    "configurationDescription": undefined,
				    "id": "static",
				    "name": "Static",
				    "supportsMode": false,
				  },
				  "outputDir": "./public",
				  "packageManager": {
				    "dlx": [
				      "npx",
				    ],
				    "exec": [
				      "npx",
				    ],
				    "lockFiles": [
				      "package-lock.json",
				    ],
				    "npx": "npx",
				    "type": "npm",
				  },
				  "projectPath": "<PROJECT_PATH>",
				  "workerName": "worker-name",
				}
			`);
		});

		test("explains why only the Worker name can change for a Next.js static export", async ({
			expect,
		}) => {
			const context = createMockContext({
				dialogs: {
					confirm: vi.fn().mockResolvedValue(true),
					prompt: vi.fn().mockResolvedValue("new-name"),
					select: vi.fn(),
				},
			});
			const details = {
				workerName: "my-worker",
				buildCommand: "npm run build",
				outputDir: "site output",
				projectPath: "<PROJECT_PATH>",
				configured: false as const,
				framework: new NextJs({ id: "next", name: "Next.js" }),
				staticSite: { outputDir: "site output" },
				packageManager: NpmPackageManager,
			};

			expect(await confirmAutoConfigDetails(details, context)).toEqual({
				...details,
				workerName: "new-name",
			});
			expect(std.out).toContain(
				"For Next.js static exports, setup uses the detected build command and output directory. You can only change the Worker name here."
			);
			expect(context.dialogs.prompt).toHaveBeenCalledTimes(1);
			expect(context.dialogs.select).not.toHaveBeenCalled();
		});

		test("settings can be updated in a plain static site without a framework nor a build script", async ({
			expect,
		}) => {
			const modifyContext = createMockContext({
				dialogs: {
					confirm: vi.fn().mockResolvedValue(true),
					prompt: vi
						.fn()
						.mockResolvedValueOnce("new-name")
						.mockResolvedValueOnce("./_public_")
						.mockResolvedValueOnce("npm run app:build"),
					select: vi.fn().mockResolvedValue("static"),
				},
			});

			const updatedAutoConfigDetails = await confirmAutoConfigDetails(
				{
					workerName: "my-worker",
					buildCommand: "npm run build",
					outputDir: "<OUTPUT_DIR>",
					projectPath: "<PROJECT_PATH>",
					configured: false,
					framework: new Static({ id: "static", name: "Static" }),
					packageManager: NpmPackageManager,
				},
				modifyContext
			);
			expect(updatedAutoConfigDetails).toMatchInlineSnapshot(`
				{
				  "buildCommand": "npm run app:build",
				  "configured": false,
				  "framework": Static {
				    "configurationDescription": undefined,
				    "id": "static",
				    "name": "Static",
				    "supportsMode": false,
				  },
				  "outputDir": "./_public_",
				  "packageManager": {
				    "dlx": [
				      "npx",
				    ],
				    "exec": [
				      "npx",
				    ],
				    "lockFiles": [
				      "package-lock.json",
				    ],
				    "npx": "npx",
				    "type": "npm",
				  },
				  "projectPath": "<PROJECT_PATH>",
				  "staticSite": {},
				  "workerName": "new-name",
				}
			`);
		});

		test("settings can be updated in a static app using a framework", async ({
			expect,
		}) => {
			const modifyContext = createMockContext({
				dialogs: {
					confirm: vi.fn().mockResolvedValue(true),
					prompt: vi
						.fn()
						.mockResolvedValueOnce("my-astro-worker")
						.mockResolvedValueOnce("")
						.mockResolvedValueOnce("npm run build"),
					select: vi.fn().mockResolvedValue("astro"),
				},
			});

			const updatedAutoConfigDetails = await confirmAutoConfigDetails(
				{
					workerName: "my-astro-site",
					buildCommand: "astro build",
					framework: new Astro({ id: "astro", name: "Astro" }),
					outputDir: "<OUTPUT_DIR>",
					projectPath: "<PROJECT_PATH>",
					configured: false,
					packageManager: NpmPackageManager,
				},
				modifyContext
			);
			expect(updatedAutoConfigDetails).toMatchInlineSnapshot(`
				{
				  "buildCommand": "npm run build",
				  "configured": false,
				  "framework": Astro {
				    "configurationDescription": "Configuring project for Astro with "astro add cloudflare"",
				    "id": "astro",
				    "name": "Astro",
				    "supportsMode": true,
				  },
				  "outputDir": "",
				  "packageManager": {
				    "dlx": [
				      "npx",
				    ],
				    "exec": [
				      "npx",
				    ],
				    "lockFiles": [
				      "package-lock.json",
				    ],
				    "npx": "npx",
				    "type": "npm",
				  },
				  "projectPath": "<PROJECT_PATH>",
				  "staticSite": undefined,
				  "workerName": "my-astro-worker",
				}
			`);
		});

		test("framework can be changed from a detected framework to another", async ({
			expect,
		}) => {
			const modifyContext = createMockContext({
				dialogs: {
					confirm: vi.fn().mockResolvedValue(true),
					prompt: vi
						.fn()
						.mockResolvedValueOnce("my-nuxt-worker")
						.mockResolvedValueOnce("./dist")
						.mockResolvedValueOnce("npm run build"),
					select: vi.fn().mockResolvedValue("nuxt"),
				},
			});

			const updatedAutoConfigDetails = await confirmAutoConfigDetails(
				{
					workerName: "my-astro-site",
					buildCommand: "astro build",
					framework: new Astro({ id: "astro", name: "Astro" }),
					outputDir: "<OUTPUT_DIR>",
					projectPath: "<PROJECT_PATH>",
					configured: false,
					packageManager: NpmPackageManager,
				},
				modifyContext
			);

			expect(updatedAutoConfigDetails.framework?.id).toBe("nuxt");
			expect(updatedAutoConfigDetails.framework?.name).toBe("Nuxt");
		});

		test("the Wrangler config's Worker name can be kept even if a new name couldn't use it", async ({
			expect,
		}) => {
			const modifyContext = createMockContext({
				dialogs: {
					confirm: vi.fn().mockResolvedValue(true),
					prompt: vi.fn().mockResolvedValue("store_api"),
					select: vi.fn().mockResolvedValue("static"),
				},
			});

			await confirmAutoConfigDetails(
				{
					workerName: "store_api",
					wranglerConfig: { name: "store_api" },
					projectPath: "<PROJECT_PATH>",
					configured: false,
					framework: new Static({ id: "static", name: "Static" }),
					outputDir: "./public",
					packageManager: NpmPackageManager,
				},
				modifyContext
			);

			const validate = vi.mocked(modifyContext.dialogs.prompt).mock
				.calls[0]?.[1]?.validate;
			expect(validate?.("store_api")).toBe(true);
			expect(validate?.("other_api")).toBe(
				"Project names must only contain lowercase characters, numbers, and dashes."
			);
		});
	});

	describe("non-interactive mode", () => {
		test("no modifications are applied in non-interactive", async ({
			expect,
		}) => {
			const nonInteractiveContext = createMockContext({
				isNonInteractiveOrCI: () => true,
				dialogs: {
					confirm: vi.fn().mockResolvedValue(false),
					prompt: vi.fn().mockResolvedValue(""),
					select: vi.fn().mockResolvedValue(""),
				},
			});

			const updatedAutoConfigDetails = await confirmAutoConfigDetails(
				{
					workerName: "worker-name",
					buildCommand: "npm run build",
					projectPath: "<PROJECT_PATH>",
					configured: false,
					framework: new Static({ id: "static", name: "Static" }),
					outputDir: "./public",
					packageManager: NpmPackageManager,
				},
				nonInteractiveContext
			);

			expect(updatedAutoConfigDetails).toMatchInlineSnapshot(`
				{
				  "buildCommand": "npm run build",
				  "configured": false,
				  "framework": Static {
				    "configurationDescription": undefined,
				    "id": "static",
				    "name": "Static",
				    "supportsMode": false,
				  },
				  "outputDir": "./public",
				  "packageManager": {
				    "dlx": [
				      "npx",
				    ],
				    "exec": [
				      "npx",
				    ],
				    "lockFiles": [
				      "package-lock.json",
				    ],
				    "npx": "npx",
				    "type": "npm",
				  },
				  "projectPath": "<PROJECT_PATH>",
				  "workerName": "worker-name",
				}
			`);
		});
	});
});
