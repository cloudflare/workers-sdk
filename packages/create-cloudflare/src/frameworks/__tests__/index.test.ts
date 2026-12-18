import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { mockPackageManager } from "helpers/__tests__/mocks";
import { writePnpmBuildApprovals } from "helpers/pnpmBuildApprovals";
import astro from "templates/astro/c3";
import honoPages from "templates/hono/pages/c3";
import honoWorkers from "templates/hono/workers/c3";
import nuxt from "templates/nuxt/c3";
import tanstackStart from "templates/tanstack-start/c3";
import { afterEach, beforeEach, describe, test, vi } from "vitest";
import { getFrameworkCli, runFrameworkGenerator } from "..";
import { createTestContext } from "../../__tests__/helpers";
import frameworkCliVersions from "../package.json";

vi.mock("which-pm-runs");
vi.mock("@cloudflare/cli-shared-helpers/command");
vi.mock("@cloudflare/cli-shared-helpers");
vi.mock("helpers/pnpmBuildApprovals");

describe.each([honoPages, honoWorkers])("Hono $platform", (template) => {
	beforeEach(() => {
		// These tests check generator arguments independently of the host's Node.js version.
		vi.stubGlobal("process", {
			...process,
			versions: { ...process.versions, node: "24.22.0" },
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	test.for([
		{ pm: "npm", version: "11.7.0" },
		{ pm: "pnpm", version: "10.33.0" },
		{ pm: "pnpm", version: "11.11.0" },
		{ pm: "yarn", version: "1.22.22" },
	])(
		"generates the starter with $pm@$version",
		async ({ pm, version }, { expect }) => {
			mockPackageManager(pm, version);
			const ctx = createTestContext();
			ctx.template = template;

			await template.generate?.(ctx);

			expect(runCommand).toHaveBeenCalledWith(
				[
					...(pm === "pnpm" ? ["pnpm", "dlx"] : ["npx"]),
					`create-hono@${template.frameworkCliPinnedVersion ?? frameworkCliVersions.dependencies["create-hono"]}`,
					ctx.project.name,
					"--template",
					`cloudflare-${template.platform}`,
					"--install",
					"--pm",
					pm,
				],
				{
					env:
						pm === "pnpm" && template.platform === "pages"
							? { pnpm_config_strict_dep_builds: "false" }
							: pm === "yarn" &&
								  !process.env.npm_config_user_agent?.startsWith("yarn")
								? { npm_config_user_agent: "yarn/1.22.22" }
								: {},
				}
			);

			if (pm === "pnpm" && template.platform === "pages") {
				expect(writePnpmBuildApprovals).toHaveBeenCalledWith(ctx.project.path);
				expect(runCommand).toHaveBeenLastCalledWith(
					["pnpm", "rebuild", "esbuild", "workerd"],
					{
						cwd: ctx.project.path,
						silent: true,
						startText: "Building dependencies",
					}
				);
				const commandCalls = vi.mocked(runCommand).mock.invocationCallOrder;
				const approvalCall = vi.mocked(writePnpmBuildApprovals).mock
					.invocationCallOrder[0];
				expect(approvalCall).toBeGreaterThan(commandCalls[0]);
				expect(approvalCall).toBeLessThan(commandCalls[1]);
			} else {
				expect(runCommand).toHaveBeenCalledTimes(1);
				expect(writePnpmBuildApprovals).not.toHaveBeenCalled();
			}
		}
	);
});

describe("frameworks", () => {
	const ctx = createTestContext();
	ctx.template.id = "solid";
	ctx.args.additionalArgs = ["--template", "potato"];
	const cli = getFrameworkCli(ctx, true);

	describe("runFrameworkGenerator", () => {
		const cases = [
			{
				pm: "npm",
				pmCmd: "npx",
				env: {},
			},
			{
				pm: "pnpm",
				pmCmd: "pnpx",
				env: {},
			},
			{
				pm: "yarn",
				pmCmd: "npx",
				env: {
					npm_config_user_agent: "yarn/1.22.22",
				},
			},
			{
				pm: "bun",
				pmCmd: "bunx",
				env: {},
			},
		];

		test.for(cases)("$pm", async ({ pm, pmCmd, env }, { expect }) => {
			mockPackageManager(pm);

			await runFrameworkGenerator(ctx, ["-p", "my-project"]);

			expect(vi.mocked(runCommand)).toHaveBeenCalledWith(
				[pmCmd, cli, "-p", "my-project", "--template", "potato"],
				{ env }
			);
		});

		test("supports follow-up commands in the project without forwarding create arguments", async ({
			expect,
		}) => {
			mockPackageManager("pnpm", "12.26.0");
			await runFrameworkGenerator(ctx, ["add", "adapter"], {
				cwd: ctx.project.path,
				includeAdditionalArgs: false,
				env: { FRAMEWORK_TEST: "value" },
			});
			expect(runCommand).toHaveBeenCalledExactlyOnceWith(
				["pnpm", "dlx", cli, "add", "adapter"],
				{ cwd: ctx.project.path, env: { FRAMEWORK_TEST: "value" } }
			);
			expect(ctx.args.additionalArgs).toEqual(["--template", "potato"]);
		});
	});
});

describe("framework CLI Node.js requirements", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	describe("Hono Workers", () => {
		test.for([
			"22.22.99",
			"23.0.0",
			"24.21.99",
			"25.0.0",
			"26.11.99",
			"27.0.0",
		])(
			"rejects Node.js %s before running create-hono",
			async (nodeVersion, { expect }) => {
				vi.stubGlobal("process", {
					...process,
					versions: { ...process.versions, node: nodeVersion },
				});
				const ctx = createTestContext();
				ctx.template = honoWorkers;

				await expect(
					runFrameworkGenerator(ctx, [ctx.project.name])
				).rejects.toThrow(
					`Hono requires Node.js ^22.23.0 || ^24.22.0 || ^26.12.0. You are using Node.js ${nodeVersion}. Please use a supported Node.js version and try again.`
				);
				expect(runCommand).not.toHaveBeenCalled();
			}
		);

		test.for([
			"22.23.0",
			"22.24.0",
			"24.22.0",
			"24.23.0",
			"26.12.0",
			"26.13.0",
		])("runs create-hono on Node.js %s", async (nodeVersion, { expect }) => {
			vi.stubGlobal("process", {
				...process,
				versions: { ...process.versions, node: nodeVersion },
			});
			mockPackageManager("pnpm");
			const ctx = createTestContext();
			ctx.template = honoWorkers;

			await runFrameworkGenerator(ctx, [ctx.project.name]);

			expect(runCommand).toHaveBeenCalledWith(
				["pnpx", getFrameworkCli(ctx), ctx.project.name],
				{ env: {} }
			);
		});
	});

	test("keeps Hono Pages available on older C3-supported Node.js versions", async ({
		expect,
	}) => {
		vi.stubGlobal("process", {
			...process,
			versions: { ...process.versions, node: "22.22.0" },
		});
		mockPackageManager("pnpm");
		const ctx = createTestContext();
		ctx.template = honoPages;

		await runFrameworkGenerator(ctx, [ctx.project.name]);

		expect(runCommand).toHaveBeenCalledWith(
			["pnpx", getFrameworkCli(ctx), ctx.project.name],
			{ env: {} }
		);
	});

	describe.each(Object.entries(astro.platformVariants))(
		"Astro (%s)",
		(_, template) => {
			test.for(["22.0.0", "22.22.0", "22.23.1", "22.23.3"])(
				"rejects Node.js %s before running create-astro",
				async (nodeVersion, { expect }) => {
					vi.stubGlobal("process", {
						...process,
						versions: { ...process.versions, node: nodeVersion },
					});
					const ctx = createTestContext();
					ctx.template = template;

					await expect(
						runFrameworkGenerator(ctx, [ctx.project.name])
					).rejects.toThrow(
						`Astro requires Node.js >=22.23.4. You are using Node.js ${nodeVersion}. Please use a supported Node.js version and try again.`
					);
					expect(runCommand).not.toHaveBeenCalled();
				}
			);

			test.for(["22.23.4", "22.24.0", "24.0.0", "26.0.0"])(
				"runs create-astro on Node.js %s",
				async (nodeVersion, { expect }) => {
					vi.stubGlobal("process", {
						...process,
						versions: { ...process.versions, node: nodeVersion },
					});
					mockPackageManager("pnpm");
					const ctx = createTestContext();
					ctx.template = template;

					await runFrameworkGenerator(ctx, [ctx.project.name]);

					expect(runCommand).toHaveBeenCalledWith(
						["pnpx", getFrameworkCli(ctx), ctx.project.name],
						{ env: {} }
					);
				}
			);
		}
	);

	describe.each(Object.entries(nuxt.platformVariants))(
		"Nuxt (%s)",
		(_, template) => {
			test.for([
				"22.0.0",
				"22.20.0",
				"22.20.99",
				"23.0.0",
				"24.0.0",
				"24.10.99",
				"25.0.0",
			])(
				"rejects Node.js %s before running nuxi",
				async (nodeVersion, { expect }) => {
					vi.stubGlobal("process", {
						...process,
						versions: { ...process.versions, node: nodeVersion },
					});
					const ctx = createTestContext();
					ctx.template = template;

					await expect(
						runFrameworkGenerator(ctx, ["init", ctx.project.name])
					).rejects.toThrow(
						`Nuxt requires Node.js ^22.21.0 || ^24.11.0 || >=26.0.0. You are using Node.js ${nodeVersion}. Please use a supported Node.js version and try again.`
					);
					expect(runCommand).not.toHaveBeenCalled();
				}
			);

			test.for([
				"22.21.0",
				"22.22.1",
				"24.11.0",
				"24.20.0",
				"26.0.0",
				"27.0.0",
			])("runs nuxi on Node.js %s", async (nodeVersion, { expect }) => {
				vi.stubGlobal("process", {
					...process,
					versions: { ...process.versions, node: nodeVersion },
				});
				mockPackageManager("pnpm");
				const ctx = createTestContext();
				ctx.template = template;

				await runFrameworkGenerator(ctx, ["init", ctx.project.name]);

				expect(runCommand).toHaveBeenCalledWith(
					["pnpx", getFrameworkCli(ctx), "init", ctx.project.name],
					{ env: {} }
				);
			});
		}
	);

	describe("TanStack Start", () => {
		test.for(["22.0.0", "22.8.99"])(
			"rejects Node.js %s before running @tanstack/cli",
			async (nodeVersion, { expect }) => {
				vi.stubGlobal("process", {
					...process,
					versions: { ...process.versions, node: nodeVersion },
				});
				const ctx = createTestContext();
				ctx.template = tanstackStart;

				await expect(
					runFrameworkGenerator(ctx, ["create", ctx.project.name])
				).rejects.toThrow(
					`TanStack Start requires Node.js ^20.17.0 || >=22.9.0. You are using Node.js ${nodeVersion}. Please use a supported Node.js version and try again.`
				);
				expect(runCommand).not.toHaveBeenCalled();
			}
		);

		test.for(["22.9.0", "24.0.0"])(
			"runs @tanstack/cli on Node.js %s",
			async (nodeVersion, { expect }) => {
				vi.stubGlobal("process", {
					...process,
					versions: { ...process.versions, node: nodeVersion },
				});
				mockPackageManager("pnpm");
				const ctx = createTestContext();
				ctx.template = tanstackStart;

				await runFrameworkGenerator(ctx, ["create", ctx.project.name]);

				expect(runCommand).toHaveBeenCalledWith(
					["pnpx", getFrameworkCli(ctx), "create", ctx.project.name],
					{ env: {} }
				);
			}
		);
	});

	test("runs other framework CLIs on C3-supported Node.js versions", async ({
		expect,
	}) => {
		vi.stubGlobal("process", {
			...process,
			versions: { ...process.versions, node: "22.0.0" },
		});
		mockPackageManager("pnpm");
		const ctx = createTestContext();
		ctx.template.frameworkCli = "create-solid";

		await runFrameworkGenerator(ctx, ["-p", ctx.project.name]);

		expect(runCommand).toHaveBeenCalledWith(
			["pnpx", getFrameworkCli(ctx), "-p", ctx.project.name],
			{ env: {} }
		);
	});
});

describe("Nuxt Node.js version pin", () => {
	runInTempDir();

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	test.for(Object.entries(nuxt.platformVariants))(
		"writes a supported .node-version inside the %s project",
		async ([platform, template], { expect }) => {
			vi.stubGlobal("process", {
				...process,
				versions: { ...process.versions, node: "22.23.1" },
			});
			const ctx = createTestContext(`nuxt-${platform}`);
			ctx.project.path = resolve(ctx.project.path);
			ctx.template = template;
			mockPackageManager("pnpm");
			vi.mocked(runCommand).mockImplementationOnce(async () => {
				mkdirSync(ctx.project.path);
				return "";
			});

			await template.generate?.(ctx);

			expect(
				readFileSync(join(ctx.project.path, ".node-version"), "utf-8")
			).toBe("22.23.1");
			expect(existsSync(".node-version")).toBe(false);
		}
	);
});
