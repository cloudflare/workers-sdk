import * as fs from "node:fs";
import { UserError } from "@cloudflare/workers-utils";
import {
	runInTempDir,
	seed,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { assertNotVoidProject } from "../../deploy/void";
import { clearOutputFilePath } from "../../output";
import { mockAccountId, mockApiToken } from "../helpers/mock-account-id";
import { mockConsoleMethods } from "../helpers/mock-console";
import { clearDialogs } from "../helpers/mock-dialogs";
import { useMockIsTTY } from "../helpers/mock-istty";
import { runWrangler } from "../helpers/run-wrangler";

vi.mock("../../package-manager", async (importOriginal) => ({
	...(await importOriginal()),
	getPackageManager() {
		return { type: "npm", npx: "npx" };
	},
}));

async function seedVoidApp() {
	await seed({
		"package.json": JSON.stringify({
			name: "my-void-app",
			scripts: { build: "vp build", dev: "vp dev" },
			devDependencies: { void: "^1.14.0", vite: "^8.0.0" },
		}),
		"vite.config.ts": `import { defineConfig } from "vite";\nimport { voidPlugin } from "void";\n\nexport default defineConfig({ plugins: [voidPlugin()] });\n`,
		"void.config.ts": `import { defineConfig } from "void/config";\n\nexport default defineConfig({});\n`,
		"routes/api/hello.ts": "export const GET = () => 'Hello';\n",
		"node_modules/void/package.json": JSON.stringify({
			name: "void",
			version: "1.14.0",
		}),
	});
}

const NOTHING_SELECTED = {
	config: { configPath: undefined },
	explicitConfigPath: undefined,
	scriptPath: undefined,
	assetsPath: undefined,
};

describe("assertNotVoidProject", () => {
	runInTempDir();

	it("stops `wrangler deploy` in a Void app", async ({ expect }) => {
		await seedVoidApp();

		const error = await assertNotVoidProject(NOTHING_SELECTED, "deploy").catch(
			(e: unknown) => e
		);

		expect(error).toBeInstanceOf(UserError);
		expect(error).toMatchObject({
			telemetryMessage: "deploy void project unsupported",
		});
		expect((error as Error).message).toMatchInlineSnapshot(`
			"It looks like you've run \`wrangler deploy\` in a Void app.
			Void builds, provisions and deploys its apps itself, so Wrangler can't deploy this project.
			Please run \`npx void deploy --platform cloudflare\` instead.
			In Workers Builds, leave the build command empty and set the deploy command to \`npx void deploy --platform cloudflare\`."
		`);
	});

	it("stops `wrangler versions upload` in a Void app", async ({ expect }) => {
		await seedVoidApp();

		const error = await assertNotVoidProject(
			NOTHING_SELECTED,
			"versions upload"
		).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(UserError);
		expect(error).toMatchObject({
			telemetryMessage: "versions upload void project unsupported",
		});
		expect((error as Error).message).toMatchInlineSnapshot(`
			"It looks like you've run \`wrangler versions upload\` in a Void app.
			Void builds and deploys its apps itself, and can't upload preview versions from Workers Builds yet.
			In Workers Builds, clear "Enable Preview Builds" under Settings > Build > Branch control.
			To deploy a preview, run \`npx void deploy --platform cloudflare --preview <name>\`. To deploy to production, run \`npx void deploy --platform cloudflare\`."
		`);
	});

	it.for([
		[
			"a Wrangler configuration file",
			{ config: { configPath: "wrangler.jsonc" } },
		],
		["`--config`", { explicitConfigPath: "wrangler.jsonc" }],
		["a script", { scriptPath: "index.js" }],
		["`--assets`", { assetsPath: "dist/client" }],
	] as const)(
		"leaves a Void app alone when %s selects what to deploy",
		async ([, selection], { expect }) => {
			await seedVoidApp();

			await expect(
				assertNotVoidProject({ ...NOTHING_SELECTED, ...selection }, "deploy")
			).resolves.toBeUndefined();
		}
	);

	it("leaves a project that isn't a Void app alone", async ({ expect }) => {
		await seed({
			"package.json": JSON.stringify({ devDependencies: { vite: "^8.0.0" } }),
			"vite.config.ts": "export default {};",
		});

		await expect(
			assertNotVoidProject(NOTHING_SELECTED, "deploy")
		).resolves.toBeUndefined();
	});
});

describe("deployment commands in a Void app", () => {
	mockAccountId();
	mockApiToken();
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();
	const std = mockConsoleMethods();

	beforeEach(async () => {
		setIsTTY(true);
		await seedVoidApp();
	});

	afterEach(() => {
		clearDialogs();
		clearOutputFilePath();
	});

	it("stops `wrangler deploy` before autoconfig changes the project", async ({
		expect,
	}) => {
		await expect(runWrangler("deploy")).rejects.toThrow(
			"Please run `npx void deploy --platform cloudflare` instead."
		);

		expect(fs.existsSync("wrangler.jsonc")).toBe(false);
		expect(std.out).not.toContain("Proceed with setup?");
	});

	it("stops `wrangler versions upload`", async ({ expect }) => {
		await expect(runWrangler("versions upload")).rejects.toThrow(
			'clear "Enable Preview Builds"'
		);
	});

	it("deploys a Void app's Worker named by a Wrangler configuration file", async ({
		expect,
	}) => {
		writeWranglerConfig({ main: "index.js" });
		fs.writeFileSync("index.js", "export default {};");

		await runWrangler("deploy --dry-run");

		expect(std.out).toContain("--dry-run: exiting now.");
	});

	it.for(["deploy", "versions upload"])(
		"runs `wrangler %s` on a configuration a redirect points to",
		async (command, { expect }) => {
			fs.mkdirSync(".wrangler/deploy", { recursive: true });
			fs.mkdirSync("dist", { recursive: true });
			fs.writeFileSync(
				".wrangler/deploy/config.json",
				JSON.stringify({ configPath: "../../dist/wrangler.json" })
			);
			fs.writeFileSync(
				"dist/wrangler.json",
				JSON.stringify({
					name: "my-void-app",
					main: "index.js",
					compatibility_date: "2026-01-01",
				})
			);
			fs.writeFileSync("dist/index.js", "export default {};");

			await runWrangler(`${command} --dry-run`);

			expect(std.out).toContain("--dry-run: exiting now.");
		}
	);
});
