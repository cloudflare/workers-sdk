import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { startMockNpmRegistry } from "@cloudflare/mock-npm-registry";
import { overrideConfigEnv } from "@cloudflare/mock-npm-registry/config-env";
import { removeDir } from "@cloudflare/workers-utils";
import getPort from "get-port";
import { applyEdits, modify } from "jsonc-parser";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { fetch } from "undici";
import { beforeAll, describe, test } from "vitest";
import { parse as parseYaml } from "yaml";
import { packageManager } from "../../../../package.json";
import { version } from "../../package.json";
import { LongLivedCommand } from "../helpers/command";
import { generateResourceName } from "../helpers/generate-resource-name";
import { seed } from "../helpers/setup";
import { waitForWorkersDev } from "../helpers/wait-for-workers-dev";
import { frameworkPackage, frameworks } from "./frameworks";
import { dependencies as frameworkVersions } from "./package.json";

const runDeployTests = process.env.WRANGLER_AUTOCONFIG_DEPLOY_TESTS === "true";
const canDeploy = Boolean(
	process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN
);
const previewTimeout = 300_000;
const failureOutputLimit = 20_000;
const shard = Number(process.env.WRANGLER_AUTOCONFIG_SHARD ?? 0);
const pnpmVersion = process.env.WRANGLER_AUTOCONFIG_PNPM_VERSION;
const projectPackageManager = pnpmVersion
	? `pnpm@${pnpmVersion}`
	: packageManager;
const cases = frameworks.filter(
	(framework, index) =>
		(shard === 0 || (index % 3) + 1 === shard) &&
		(!pnpmVersion || framework.packageManager !== "npm")
);
assert(
	[0, 1, 2, 3].includes(shard),
	"Autoconfig shard must be between 1 and 3"
);

describe.concurrent("wrangler setup on framework starters", () => {
	let pnpmBinDir: string | undefined;

	beforeAll(async () => {
		assert(
			!runDeployTests || canDeploy,
			"Deployment tests require Cloudflare test account credentials"
		);
		if (pnpmVersion) {
			pnpmBinDir = execFileSync(
				"pnpm",
				[
					"--reporter=silent",
					`--package=${projectPackageManager}`,
					"dlx",
					"node",
					"-p",
					'process.env.PATH.split(require("node:path").delimiter)[0]',
				],
				{
					encoding: "utf8",
					env: { ...process.env, GITHUB_TOKEN: undefined },
					timeout: 120_000,
				}
			).trim();
			assert(pnpmBinDir, `Could not locate ${projectPackageManager}`);
		}
		return startMockNpmRegistry("wrangler");
	});

	test.for(cases)("$name", async (framework, { expect, onTestFinished }) => {
		const root = await mkdtemp(
			join(await realpath(tmpdir()), "wrangler-autoconfig-")
		);
		onTestFinished(() => removeDir(root));
		const name = generateResourceName("autoconfig", 8);
		const project = join(root, name);
		const pm = framework.packageManager ?? "pnpm";
		const env = frameworkEnv(root, pm, pm === "pnpm" ? pnpmBinDir : undefined);
		const deployEnv = {
			...env,
			CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
			CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
			NODE_ENV: "production",
		};
		if (pm === "pnpm") {
			await writeFile(
				join(root, "package.json"),
				JSON.stringify({ private: true, packageManager: projectPackageManager })
			);
			const actualVersion = (
				await run("pnpm", ["--version"], root, env)
			).trim();
			expect(`pnpm@${actualVersion}`).toBe(projectPackageManager);
		}
		const [generator, ...generatorArgs] = framework.generator;
		await run(
			pm,
			[
				...(pm === "npm" ? ["exec", "--yes", "--"] : ["dlx"]),
				frameworkPackage(generator),
				...generatorArgs.map((arg) => (arg === "{project}" ? name : arg)),
			],
			root,
			generator === "create-rwsdk"
				? { ...env, GITHUB_API_TOKEN: process.env.GITHUB_TOKEN }
				: env,
			framework.prompts
		);

		const manifest = join(project, "package.json");
		const pkg = JSON.parse(await readFile(manifest, "utf8")) as {
			name?: string;
			packageManager?: string;
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
		};
		pkg.name = name;
		if (pm === "pnpm") {
			pkg.packageManager = projectPackageManager;
		} else {
			delete pkg.packageManager;
			await rm(join(project, "pnpm-lock.yaml"), { force: true });
		}
		delete pkg.dependencies?.wrangler;
		pkg.devDependencies = { ...pkg.devDependencies, wrangler: version };
		if (framework.name === "Vike") {
			for (const dependencies of [pkg.dependencies, pkg.devDependencies]) {
				if (dependencies?.["vike-react"]) {
					dependencies["vike-react"] = frameworkVersions["vike-react"];
				}
			}
		}
		await writeFile(manifest, JSON.stringify(pkg, null, 2));
		await run(
			pm,
			["install", ...(pm === "pnpm" ? ["--no-frozen-lockfile"] : [])],
			project,
			env
		);
		const execArgs = pm === "npm" ? ["exec", "--"] : ["exec"];
		await run(
			pm,
			[...execArgs, "wrangler", "setup", "--yes", "--no-install-wrangler"],
			project,
			env
		);
		if (framework.usesAstroAdapter) {
			expect(findWranglerConfig(project)).toBeUndefined();
			expect(
				await readFile(join(project, "astro.config.mjs"), "utf8")
			).toContain("@astrojs/cloudflare");
		}
		if (framework.vitePlugin && pm === "pnpm") {
			const workspace = await readFile(
				join(project, "pnpm-workspace.yaml"),
				"utf8"
			);
			expect(parseYaml(workspace)).toMatchObject({
				allowBuilds: { esbuild: true, workerd: true },
			});
			await removeDir(join(project, "node_modules"));
			await run(
				pm,
				["install", "--frozen-lockfile"],
				project,
				overrideConfigEnv(env, { "strict-dep-builds": "true" }).env
			);
		}
		if (framework.name === "Nuxt UI") {
			const configPath = join(project, "nuxt.config.ts");
			const config = await readFile(configPath, "utf8");
			const uiOptions = /\bui:\s*\{/;
			const updated = uiOptions.test(config)
				? config.replace(uiOptions, "$&\n    fonts: false,")
				: config.replace(
						"defineNuxtConfig({",
						"defineNuxtConfig({\n  ui: { fonts: false },"
					);
			assert.notEqual(updated, config);
			await writeFile(configPath, updated);
		}
		if (framework.name === "Next.js") {
			const configPath = join(project, "next.config.ts");
			const config = await readFile(configPath, "utf8");
			await writeFile(
				configPath,
				config.replaceAll(
					/(\b(?:cacheComponents|partialPrefetching):\s*)true\b/g,
					"$1false"
				)
			);
		}

		if (runDeployTests && !framework.usesAstroAdapter) {
			onTestFinished(async () => {
				await run(
					pm,
					[...execArgs, "wrangler", "delete", "--force", "--name", name],
					project,
					deployEnv
				);
			}, 60_000);
			const output = await run(
				pm,
				["run", framework.deployScript ?? "deploy"],
				project,
				deployEnv
			);
			const deployedUrl = output.match(/https:\/\/[^\s]+\.workers\.dev/)?.[0];
			assert(deployedUrl, `No deployment URL in:\n${output}`);
			const response = await waitForWorkersDev(deployedUrl);
			expect(response.ok).toBe(true);
			expect(await response.text()).toContain(framework.page);
		}

		await addPreviewFixture(framework.name, project);
		if (framework.types) {
			await run(pm, [...execArgs, "wrangler", "types"], project, env);
			const types = await readFile(
				join(project, "worker-configuration.d.ts"),
				"utf8"
			);
			expect(types).toMatch(/\bTEST:\s/);
		}
		if (framework.vitePlugin) {
			const updatedPackage = JSON.parse(await readFile(manifest, "utf8"));
			expect(updatedPackage.devDependencies).toHaveProperty([
				"@cloudflare/vite-plugin",
			]);
			const config = await readFile(join(project, "vite.config.ts"), "utf8");
			expect(config).toMatch(
				/import\s*\{\s*cloudflare\s*\}\s*from\s*["']@cloudflare\/vite-plugin["']/
			);
			expect(config).toMatch(/plugins:\s*\[[^\]]*\bcloudflare\s*\(/);
		}
		if (framework.dev) {
			await verifyRoute(pm, "dev", project, env, "/", framework.page, [
				"--host=127.0.0.1",
			]);
		}
		if (framework.build) {
			await run(pm, ["run", "build"], project, env);
		}
		const preview = framework.preview ?? {
			path: "/",
			text: framework.page,
		};
		await verifyRoute(
			pm,
			"preview",
			project,
			env,
			preview.path,
			preview.text,
			preview.args,
			framework.usesAstroAdapter ? "astro" : undefined
		);
	});
});

function frameworkEnv(
	root: string,
	pm: string,
	pnpmBinDir?: string
): NodeJS.ProcessEnv {
	return overrideConfigEnv(
		{
			PATH: pnpmBinDir
				? [pnpmBinDir, process.env.PATH].join(delimiter)
				: process.env.PATH,
			HOME: root,
			TMPDIR: process.env.TMPDIR,
			CI: "true",
			COREPACK_HOME:
				process.env.COREPACK_HOME ?? join(homedir(), ".cache/node/corepack"),
			GIT_TERMINAL_PROMPT: "0",
			XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
			XDG_CACHE_HOME: join(root, "cache"),
			PNPM_HOME: join(root, "pnpm"),
			NPM_CONFIG_USERCONFIG: process.env.NPM_CONFIG_USERCONFIG,
			npm_config_userconfig: process.env.npm_config_userconfig,
			npm_config_registry: process.env.npm_config_registry,
			WRANGLER_SEND_METRICS: "false",
			NEXT_TELEMETRY_DISABLED: "1",
		},
		{
			cache: join(root, "npm"),
			...(pm === "pnpm" && {
				"minimum-release-age": "0",
				"manage-package-manager-versions": "false",
				"pm-on-fail": "ignore",
				"strict-dep-builds": "false",
				"store-dir": join(root, "store"),
			}),
		}
	).env;
}

async function run(
	executable: string,
	args: string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
	prompts: RegExp[] = []
) {
	const command = new LongLivedCommand([executable, ...args], {
		cwd,
		env,
		silent: true,
		timeout: 300_000,
	});
	try {
		for (const prompt of prompts) {
			await command.readUntil(prompt, 120_000);
			command.writeInput("\r");
		}
		const status = await command.exitCode;
		const output = await command.output;
		assert.equal(
			status,
			0,
			`${executable} ${args.join(" ")} failed:\n${output}`
		);
		return output;
	} finally {
		await command.stop();
	}
}

async function verifyRoute(
	pm: string,
	script: string,
	cwd: string,
	env: NodeJS.ProcessEnv,
	path: string,
	text: string,
	args: string[] = [],
	cli?: string
) {
	const port = await getPort();
	const command = new LongLivedCommand(
		[
			pm,
			...(cli ? ["exec", ...(pm === "npm" ? ["--"] : []), cli] : ["run"]),
			script,
			...(!cli && pm === "npm" ? ["--"] : []),
			...args,
			"--port",
			String(port),
		],
		{
			cwd,
			env: {
				...env,
				NODE_ENV: script === "preview" ? "production" : "development",
			},
			silent: true,
		}
	);
	const stopPolling = new AbortController();
	const url = `http://localhost:${port}${path}`;
	try {
		await Promise.race([
			(async () => {
				const deadline = Date.now() + previewTimeout;
				while (Date.now() < deadline) {
					const response = await fetch(url, {
						signal: AbortSignal.any([
							stopPolling.signal,
							AbortSignal.timeout(5_000),
						]),
					}).catch(() => undefined);
					const body = await response?.text().catch(() => undefined);
					if (response?.ok && body?.includes(text)) {
						return;
					}
					await setTimeout(1_000, undefined, { signal: stopPolling.signal });
				}
				throw new Error(`Timed out waiting for ${url}`);
			})(),
			command.exitCode.then((status) => {
				throw new Error(`Preview exited with status ${status}`);
			}),
		]);
	} catch (error) {
		throw new Error(
			`${pm} run ${script} did not serve ${text} at ${path}:\n${command.currentOutput.slice(-failureOutputLimit)}`,
			{ cause: error }
		);
	} finally {
		stopPolling.abort();
		await command.stop();
	}
}

function findWranglerConfig(project: string) {
	return ["wrangler.jsonc", "wrangler.json", "wrangler.toml"].find((filename) =>
		existsSync(join(project, filename))
	);
}

async function addPreviewFixture(framework: string, project: string) {
	const files = {
		SvelteKit: {
			"src/routes/test/+server.ts":
				'import { env } from "cloudflare:workers";\nexport function GET() { return Response.json({ test: env.TEST }); }\n',
		},
		Astro: {
			"src/pages/test.astro":
				'---\nimport { env } from "cloudflare:workers";\nexport const prerender = false;\n---\n<p>{JSON.stringify(env.TEST)}</p>\n',
		},
		Nuxt: {
			"server/routes/test.ts":
				"export default eventHandler((event) => ({ test: event.context.cloudflare?.env.TEST }));\n",
		},
	};
	const fixture =
		framework === "SvelteKit"
			? files.SvelteKit
			: framework === "Astro 5"
				? files.Astro
				: framework.startsWith("Nuxt ")
					? files.Nuxt
					: undefined;
	const filename = findWranglerConfig(project);
	if (filename) {
		const path = join(project, filename);
		const source = await readFile(path, "utf8");
		if (filename.endsWith(".toml")) {
			const config = parseToml(source);
			config.dev = {
				...(config.dev as Record<string, unknown>),
				inspector_port: 0,
			};
			if (fixture) {
				config.vars = {
					...(config.vars as Record<string, unknown>),
					TEST: "autoconfig-test",
				};
			}
			await writeFile(path, stringifyToml(config));
		} else {
			const options = {
				formattingOptions: { insertSpaces: false, tabSize: 2 },
			};
			let config = applyEdits(
				source,
				modify(source, ["dev", "inspector_port"], 0, options)
			);
			if (fixture) {
				config = applyEdits(
					config,
					modify(config, ["vars", "TEST"], "autoconfig-test", options)
				);
			}
			await writeFile(path, config);
		}
	}
	if (fixture) {
		assert(filename, `No Wrangler configuration for ${framework}`);
		await seed(project, fixture);
	}
}
