import { mkdirSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { assert, beforeAll, describe, test, vi } from "vitest";
import {
	fetchJson,
	isBuildAndPreviewOnWindows,
	runCommand,
	runLongLived,
	seed,
	waitForReady,
} from "./helpers.js";

const commands = ["dev", "buildAndPreview"] as const;
const isWindows = process.platform === "win32";
const workersDomain =
	process.env.E2E_ACCOUNT_WORKERS_DEV_DOMAIN ??
	"devprod-testing7928.workers.dev";

// Remote bindings tests are skipped on Windows due to slow/unreliable remote proxy
// session initialization times in CI, which causes intermittent timeout failures.
// See: https://jira.cfdata.org/browse/DEVX-2030
if (isWindows) {
	describe.skip("Skipping remote bindings tests on Windows.");
} else if (
	!process.env.CLOUDFLARE_ACCOUNT_ID ||
	!process.env.CLOUDFLARE_API_TOKEN
) {
	describe.skip("Skipping remote bindings tests without account credentials.");
} else {
	// Note: the reload test applies changes to the fixture files, so we do want the
	//       tests to run sequentially in order to avoid race conditions
	describe("remote bindings tests", { concurrent: false }, () => {
		const replacements = {
			"<<REMOTE_WORKER_PLACEHOLDER>>": `preserve-e2e-vite-remote`,
			"<<REMOTE_WORKER_PLACEHOLDER_ALT>>": `preserve-e2e-vite-remote-alt`,
		};

		const projectPath = seed("remote-bindings", { pm: "pnpm", replacements });

		beforeAll(async () => {
			try {
				assert(
					(await fetch(`https://preserve-e2e-vite-remote.${workersDomain}/`))
						.status !== 404
				);
			} catch {
				runCommand(`npx wrangler deploy`, `${projectPath}/remote-worker`);
			}
			try {
				assert(
					(
						await fetch(
							`https://preserve-e2e-vite-remote-alt.${workersDomain}/`
						)
					).status !== 404
				);
			} catch {
				runCommand(`npx wrangler deploy`, `${projectPath}/remote-worker-alt`);
			}
		}, 35_000);

		describe.each(commands)('with "%s" command', (command) => {
			test.skipIf(isBuildAndPreviewOnWindows(command))(
				"can fetch from both local (/auxiliary) and remote workers",
				async ({ expect }) => {
					const proc = await runLongLived("pnpm", command, projectPath);
					const url = await waitForReady(proc);
					expect(await fetchJson(url)).toEqual({
						localWorkerResponse: {
							remoteWorkerResponse: "Hello from an alternative remote worker",
						},
						remoteWorkerResponse: "Hello from a remote worker",
					});
				}
			);

			// This test checks that wrapped bindings (e.g. AI) which rely on additional workers with an authed connection to the CF API work
			test.skipIf(isBuildAndPreviewOnWindows(command))(
				"Wrapped bindings (e.g. Workers AI) can serve a request",
				async ({ expect }) => {
					const proc = await runLongLived("pnpm", command, projectPath);
					const url = await waitForReady(proc);

					expect(await fetchJson(url + "/ai/")).toEqual({
						response: expect.stringContaining("Workers AI"),
					});
				}
			);
		});

		test("reflects changes applied during dev", async ({ expect }) => {
			const proc = await runLongLived("pnpm", "dev", projectPath);
			const url = await waitForReady(proc);
			expect(await fetchJson(url)).toEqual({
				localWorkerResponse: {
					remoteWorkerResponse: "Hello from an alternative remote worker",
				},
				remoteWorkerResponse: "Hello from a remote worker",
			});

			const entryWorkerPath = `${projectPath}/entry-worker/src/index.ts`;
			const entryWorkerContent = await readFile(entryWorkerPath, "utf8");

			await writeFile(
				entryWorkerPath,
				entryWorkerContent
					.replace(
						"localWorkerResponse: await",
						"localWorkerResponseJson: await"
					)
					.replace(
						"remoteWorkerResponse: await",
						"remoteWorkerResponseText: await"
					),
				"utf8"
			);

			await setTimeout(500);

			await vi.waitFor(
				async () => {
					expect(await fetchJson(url)).toEqual({
						localWorkerResponseJson: {
							remoteWorkerResponse: "Hello from an alternative remote worker",
						},
						remoteWorkerResponseText: "Hello from a remote worker",
					});
				},
				{ timeout: 5_000, interval: 250 }
			);

			await writeFile(entryWorkerPath, entryWorkerContent, "utf8");

			await vi.waitFor(
				async () => {
					expect(await fetchJson(url)).toEqual({
						localWorkerResponse: {
							remoteWorkerResponse: "Hello from an alternative remote worker",
						},
						remoteWorkerResponse: "Hello from a remote worker",
					});
				},
				{ timeout: 5_000, interval: 250 }
			);
		});
	});

	describe("remote bindings with an invalid account ID", () => {
		const projectPath = seed("remote-bindings-config-account-id", {
			pm: "pnpm",
		});

		test("for connection to remote bindings during dev the accountId in cloudflare.config.ts is used", async ({
			expect,
		}) => {
			const proc = await runLongLived("pnpm", "dev", projectPath, {
				// `CLOUDFLARE_ACCOUNT_ID` (or the deprecated `CF_ACCOUNT_ID`) takes precedence over the configured `accountId`
				CLOUDFLARE_ACCOUNT_ID: undefined,
				CF_ACCOUNT_ID: undefined,
			});
			const url = await waitForReady(proc);
			expect(await (await fetch(url)).text()).toBe("Hello world");
			expect(proc.stderr).not.toContain(
				"/accounts/not-a-valid-account-id-abc/"
			);
			expect(
				(await fetch(`${url}/remote`, { signal: AbortSignal.timeout(20_000) }))
					.ok
			).toBe(false);
			await vi.waitFor(
				async () => {
					expect(proc.stderr).toMatch(
						// Note: this error message shows that we're attempting to establish the remote proxy connection
						//       using the "not-a-valid-account-id-abc" account id
						/A request to the Cloudflare API \(\/accounts\/not-a-valid-account-id-abc\/.*?\) failed/
					);
				},
				{
					timeout: 10_000,
				}
			);
		});
	});

	describe.skipIf(isWindows)("failure to connect to remote bindings", () => {
		const projectPath = seed("remote-bindings-incorrect-r2-config", {
			pm: "pnpm",
		});

		describe.each(commands)('with "%s" command', (command) => {
			test("fails the binding request and keeps serving local requests", async ({
				expect,
			}) => {
				const proc = await runLongLived("pnpm", command, projectPath);
				const url = await waitForReady(proc);

				expect(proc.stderr).not.toContain("Could not connect remote bindings");
				expect(
					(
						await fetch(`${url}/remote`, {
							signal: AbortSignal.timeout(20_000),
						})
					).ok
				).toBe(false);
				await vi.waitFor(() => {
					expect(proc.stderr).toContain(
						"R2 bucket 'non-existent-r2-bucket' not found. Verify the bucket exists in your account and that the bucket_name in your configuration is correct. [code: 10085]"
					);
					expect(proc.stderr).toContain("Could not connect remote bindings");
				});
				expect(await (await fetch(url)).text()).toBe("Hello");
			});
		});
	});
}

describe.skipIf(isWindows)(
	"remote bindings resolve auth profile from vite config root",
	() => {
		const projectPath = seed("remote-bindings-config-account-id", {
			pm: "pnpm",
		});

		test("uses directory-bound auth profile instead of triggering oauth", async ({
			expect,
		}) => {
			// Set up a fake HOME with a cf global config directory containing:
			//  - a named profile with a dummy oauth token
			//  - a directory binding mapping the project path to that profile
			const fakeHome = path.join(projectPath, ".fake-home");
			const xdgConfigHome = path.join(fakeHome, ".config");
			const cfDir = path.join(xdgConfigHome, "cloudflare");

			mkdirSync(path.join(cfDir, "config"), { recursive: true });
			writeFileSync(
				path.join(cfDir, "config", "e2e-test-profile.json"),
				JSON.stringify({
					oauth_token: "fake-oauth-token-for-e2e-test",
					refresh_token: "fake-refresh-token",
					expiration_time: "2099-01-01T00:00:00+00:00",
				})
			);

			mkdirSync(path.join(cfDir, "profiles"), { recursive: true });
			writeFileSync(
				path.join(cfDir, "profiles", "directory-bindings.json"),
				JSON.stringify({ [projectPath]: "e2e-test-profile" })
			);

			const proc = await runLongLived("pnpm", "dev", projectPath, {
				HOME: fakeHome,
				XDG_CONFIG_HOME: xdgConfigHome,
				CLOUDFLARE_API_TOKEN: undefined,
				CLOUDFLARE_API_KEY: undefined,
				CLOUDFLARE_EMAIL: undefined,
				// `CLOUDFLARE_ACCOUNT_ID` (or the deprecated `CF_ACCOUNT_ID`) takes precedence over the configured `accountId`
				CLOUDFLARE_ACCOUNT_ID: undefined,
				CF_ACCOUNT_ID: undefined,
			});
			const url = await waitForReady(proc);
			expect(
				(await fetch(`${url}/remote`, { signal: AbortSignal.timeout(20_000) }))
					.ok
			).toBe(false);

			// as opposed to hitting the OAuth path, which would indicate that the profile did not register
			await vi.waitFor(
				async () => {
					expect(proc.stderr).toMatch(
						/A request to the Cloudflare API \(\/accounts\/not-a-valid-account-id-abc\/.*?\) failed/
					);
				},
				{
					timeout: 10_000,
				}
			);
		});
	}
);

describe.skipIf(isWindows)("remote bindings disabled", () => {
	const projectPath = seed("remote-bindings-disabled", { pm: "pnpm" });

	describe.each(commands)('with "%s" command', (command) => {
		test("cannot connect to remote bindings", async ({ expect }) => {
			const proc = await runLongLived("pnpm", command, projectPath);
			const url = await waitForReady(proc);

			const response = await fetch(url);

			const responseText = await response.text();

			expect(responseText).toContain("Error");
			expect(responseText).toContain("Binding AI needs to be run remotely");
		});
	});
});
