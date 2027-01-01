import * as fs from "node:fs";
import { writeFileSync } from "node:fs";
import readline from "node:readline";
import {
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import * as TOML from "smol-toml";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import {
	VERSION_NOT_DEPLOYED_ERR_CODE,
	VERSION_SETTINGS_NOT_DEPLOYED_ERR_CODE,
} from "../secret";
import {
	WORKER_NOT_FOUND_ERR_CODE,
	workerNotFoundErrorMessage,
} from "../utils/worker-not-found-error";
import { mockAccountId, mockApiToken } from "./helpers/mock-account-id";
import { mockConsoleMethods } from "./helpers/mock-console";
import { clearDialogs, mockConfirm, mockPrompt } from "./helpers/mock-dialogs";
import { useMockIsTTY } from "./helpers/mock-istty";
import { useMockStdin } from "./helpers/mock-stdin";
import { msw } from "./helpers/msw";
import {
	mswFailMembershipHandler,
	mswFailAccountsHandler,
	getMswSuccessMembershipHandlers,
} from "./helpers/msw/handlers/user";
import { runWrangler } from "./helpers/run-wrangler";
import type { Interface } from "node:readline";
import type { ExpectStatic } from "vitest";

function createFetchResult(
	result: unknown,
	success = true,
	errors: { code: number; message: string }[] = []
) {
	return {
		success,
		errors,
		messages: [],
		result,
	};
}

function mockNoWorkerFound({ isBulk = false } = {}) {
	if (isBulk) {
		msw.use(
			http.patch(
				"*/accounts/:accountId/workers/scripts/:scriptName/secrets-bulk",
				async () => {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{
								code: WORKER_NOT_FOUND_ERR_CODE,
								message: workerNotFoundErrorMessage,
							},
						])
					);
				},
				{ once: true }
			)
		);
	} else {
		msw.use(
			http.put(
				"*/accounts/:accountId/workers/scripts/:scriptName/secrets",
				async () => {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{
								code: WORKER_NOT_FOUND_ERR_CODE,
								message: workerNotFoundErrorMessage,
							},
						])
					);
				},
				{ once: true }
			)
		);
	}
}

function mockReadlineInput(input: string) {
	vi.spyOn(readline, "createInterface").mockImplementation(
		() => input.split(/\r?\n/) as unknown as Interface
	);
}

describe("wrangler secret", () => {
	const std = mockConsoleMethods();
	const { setIsTTY } = useMockIsTTY();
	runInTempDir();
	mockAccountId();
	mockApiToken();
	afterEach(() => {
		clearDialogs();
	});

	describe("put", () => {
		function mockPutRequest(
			expect: ExpectStatic,
			input: { name: string; text: string },
			env?: string,
			expectedScriptName = "script-name"
		) {
			msw.use(
				http.put(
					`*/accounts/:accountId/workers/scripts/:scriptName/secrets`,
					async ({ request, params }) => {
						expect(params.accountId).toEqual("some-account-id");
						expect(params.scriptName).toEqual(
							env ? `${expectedScriptName}-${env}` : expectedScriptName
						);
						const { name, text, type } = (await request.json()) as Record<
							string,
							string
						>;
						expect(type).toEqual("secret_text");
						expect(name).toEqual(input.name);
						expect(text).toEqual(input.text);

						return HttpResponse.json(createFetchResult({ name, type }));
					},
					{ once: true }
				)
			);
		}

		it("should error helpfully if pages_build_output_dir is set", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"wrangler.toml",
				TOML.stringify({
					pages_build_output_dir: "public",
					name: "script-name",
				}),
				"utf-8"
			);
			await expect(
				runWrangler("secret put secret-name")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`
				[Error: It looks like you've run a Workers-specific command in a Pages project.
				For Pages, please run \`wrangler pages secret put\` instead.]
			`
			);
		});

		describe("interactive", () => {
			beforeEach(() => {
				setIsTTY(true);
			});

			it("should trim stdin secret value", async ({ expect }) => {
				mockPrompt({
					text: "Enter a secret value:",
					options: { isSecret: true },
					result: `hunter2
          `,
				});

				mockPutRequest(expect, { name: `secret-name`, text: `hunter2` });
				await runWrangler("secret put secret-name --name script-name");
				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					🌀 Creating the secret for the Worker "script-name"
					✨ Success! Uploaded secret secret-name"
				`);
			});

			it("should create a secret", async ({ expect }) => {
				mockPrompt({
					text: "Enter a secret value:",
					options: { isSecret: true },
					result: "the-secret",
				});

				mockPutRequest(
					expect,
					{ name: "the-key", text: "the-secret" },
					"some-env"
				);
				await runWrangler(
					"secret put the-key --name script-name --env some-env"
				);

				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					🌀 Creating the secret for the Worker "script-name-some-env"
					✨ Success! Uploaded secret the-key"
				`);
				expect(std.err).toMatchInlineSnapshot(`""`);
			});

			it("should error without a script name", async ({ expect }) => {
				let error: Error | undefined;
				try {
					await runWrangler("secret put the-key");
				} catch (e) {
					error = e as Error;
				}
				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					"
				`);
				expect(std.err).toMatchInlineSnapshot(`
					"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mRequired Worker name missing. Please specify the Worker name in your Wrangler configuration file, or pass it as an argument with \`--name <worker-name>\`[0m

					"
				`);
				expect(error).toMatchInlineSnapshot(
					`[Error: Required Worker name missing. Please specify the Worker name in your Wrangler configuration file, or pass it as an argument with \`--name <worker-name>\`]`
				);
			});

			it("should ask to create a new Worker if no Worker is found under the provided name and abort if declined", async ({
				expect,
			}) => {
				mockPrompt({
					text: "Enter a secret value:",
					options: { isSecret: true },
					result: `hunter2`,
				});
				mockNoWorkerFound();
				mockConfirm({
					text: `There doesn't seem to be a Worker called "non-existent-worker". Do you want to create a new Worker with that name and add secrets to it?`,
					options: { defaultValue: false },
					result: false,
				});
				expect(
					await runWrangler("secret put the-key --name non-existent-worker")
				);
				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					🌀 Creating the secret for the Worker "non-existent-worker"
					Aborting. No secrets added."
				`);
			});

			it("should create a new Worker if no Worker is found under the provided name and confirmed interactively", async ({
				expect,
			}) => {
				mockPrompt({
					text: "Enter a secret value:",
					options: { isSecret: true },
					result: "hunter2",
				});
				mockPutRequest(
					expect,
					{ name: "the-key", text: "hunter2" },
					undefined,
					"non-existent-worker"
				);
				mockNoWorkerFound();
				msw.use(
					http.put(
						"*/accounts/:accountId/workers/scripts/:name",
						async ({ params }) => {
							expect(params.name).toEqual("non-existent-worker");
							return HttpResponse.json(
								createFetchResult({ name: params.name })
							);
						},
						{ once: true }
					)
				);
				mockConfirm({
					text: `There doesn't seem to be a Worker called "non-existent-worker". Do you want to create a new Worker with that name and add secrets to it?`,
					options: { defaultValue: false },
					result: true,
				});
				await runWrangler("secret put the-key --name non-existent-worker");
				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					🌀 Creating the secret for the Worker "non-existent-worker"
					🌀 Creating new Worker "non-existent-worker"...
					✨ Success! Uploaded secret the-key"
				`);
			});
		});

		describe("non-interactive", () => {
			beforeEach(() => {
				setIsTTY(false);
			});
			const mockStdIn = useMockStdin({ isTTY: false });

			it("should trim stdin secret value, from piped input", async ({
				expect,
			}) => {
				mockPutRequest(expect, { name: "the-key", text: "the-secret" });
				// Pipe the secret in as three chunks to test that we reconstitute it correctly.
				mockStdIn.send(
					`the`,
					`-`,
					`secret
          ` // whitespace & newline being removed
				);
				await runWrangler("secret put the-key --name script-name");

				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					🌀 Creating the secret for the Worker "script-name"
					✨ Success! Uploaded secret the-key"
				`);
				expect(std.warn).toMatchInlineSnapshot(`""`);
				expect(std.err).toMatchInlineSnapshot(`""`);
			});

			it("should create a secret, from piped input", async ({ expect }) => {
				mockPutRequest(expect, { name: "the-key", text: "the-secret" });
				// Pipe the secret in as three chunks to test that we reconstitute it correctly.
				mockStdIn.send("the", "-", "secret");
				await runWrangler("secret put the-key --name script-name");

				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					🌀 Creating the secret for the Worker "script-name"
					✨ Success! Uploaded secret the-key"
				`);
				expect(std.warn).toMatchInlineSnapshot(`""`);
				expect(std.err).toMatchInlineSnapshot(`""`);
			});

			it.for([
				{ description: "nothing is piped in", chunks: [] },
				{ description: "only whitespace is piped in", chunks: [" \n", "\t\n"] },
			])(
				"should warn, and still upload an empty secret, if $description",
				async ({ chunks }, { expect }) => {
					// Stdin ends after these chunks, as it does at once when nothing is piped in.
					mockStdIn.send(...chunks);
					mockPutRequest(expect, { name: "the-key", text: "" });
					await runWrangler("secret put the-key --name script-name");

					expect(std.warn).toContain(
						"No secret value was provided on stdin, so the secret will be set to an empty string."
					);
					expect(std.out).toContain("Success! Uploaded secret the-key");
				}
			);

			it("should error if the piped input fails", async ({ expect }) => {
				mockPutRequest(expect, { name: "the-key", text: "the-secret" });
				mockStdIn.throwError(new Error("Error in stdin stream"));
				await expect(
					runWrangler("secret put the-key --name script-name")
				).rejects.toThrowErrorMatchingInlineSnapshot(
					`[Error: Error in stdin stream]`
				);

				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────

					[32mIf you think this is a bug then please create an issue at https://github.com/cloudflare/workers-sdk/issues/new/choose[0m"
				`);
				expect(std.warn).toMatchInlineSnapshot(`""`);
			});

			it("should error and not create a new worker if no worker is found under the provided name", async ({
				expect,
			}) => {
				mockStdIn.send("hunter2");
				mockNoWorkerFound();
				let createDraftWorkerRequests = 0;
				msw.use(
					http.put("*/accounts/:accountId/workers/scripts/:name", async () => {
						createDraftWorkerRequests++;
						return HttpResponse.json(createFetchResult(null));
					})
				);
				await expect(
					runWrangler("secret put the-key --name non-existent-worker")
				).rejects.toThrowErrorMatchingInlineSnapshot(`
					[Error: Worker "non-existent-worker" not found.

					Wrangler will not automatically create a new Worker in non-interactive mode.
					If this is a new Worker, deploy it first with \`wrangler deploy\` (or \`wrangler deploy --secrets-file <path>\`).
					Otherwise, check that the Worker name is correct and you're logged into the right account.]
				`);
				expect(createDraftWorkerRequests).toBe(0);
			});

			describe("with accountId", () => {
				mockAccountId({ accountId: null });

				it("should error if request for available accounts fails", async ({
					expect,
				}) => {
					msw.use(mswFailAccountsHandler, ...getMswSuccessMembershipHandlers());
					await expect(
						runWrangler("pages secret put the-key --project some-project-name")
					).rejects.toThrowErrorMatchingInlineSnapshot(
						`[APIError: A request to the Cloudflare API (/accounts) failed.]`
					);
				});

				it("should error if request for available memberships fails", async ({
					expect,
				}) => {
					msw.use(
						mswFailMembershipHandler,
						...getMswSuccessMembershipHandlers()
					);
					await expect(
						runWrangler("pages secret put the-key --project some-project-name")
					).rejects.toThrowErrorMatchingInlineSnapshot(
						`[APIError: A request to the Cloudflare API (/memberships) failed.]`
					);
				});

				it("should error if a user has no account", async ({ expect }) => {
					msw.use(...getMswSuccessMembershipHandlers([]));
					await expect(runWrangler("secret put the-key --name script-name"))
						.rejects.toThrowErrorMatchingInlineSnapshot(`
						[Error: Failed to automatically retrieve account IDs for the logged in user.
						In a non-interactive environment, it is mandatory to specify an account ID, either by assigning its value to CLOUDFLARE_ACCOUNT_ID, or in your Wrangler configuration file.
						Alternatively, try running \`wrangler login\` to re-authenticate.]
					`);
				});

				it("should use the account from wrangler.toml", async ({ expect }) => {
					fs.writeFileSync(
						"wrangler.toml",
						TOML.stringify({
							account_id: "some-account-id",
						}),
						"utf-8"
					);
					mockStdIn.send("the-secret");
					mockPutRequest(expect, { name: "the-key", text: "the-secret" });
					await runWrangler("secret put the-key --name script-name");
					expect(std.out).toMatchInlineSnapshot(`
						"
						 ⛅️ wrangler x.x.x
						──────────────────
						🌀 Creating the secret for the Worker "script-name"
						✨ Success! Uploaded secret the-key"
					`);
					expect(std.warn).toMatchInlineSnapshot(`""`);
					expect(std.err).toMatchInlineSnapshot(`""`);
				});

				it("should error if a user has multiple accounts, and has not specified an account in wrangler.toml", async ({
					expect,
				}) => {
					msw.use(...getMswSuccessMembershipHandlers());

					await expect(runWrangler("secret put the-key --name script-name"))
						.rejects.toThrowErrorMatchingInlineSnapshot(`
						[Error: More than one account available but unable to select one in non-interactive mode.
						Please set the appropriate account ID in your Wrangler configuration file or assign it to the \`CLOUDFLARE_ACCOUNT_ID\` environment variable.
						Available accounts are (\`<name>\`: \`<account_id>\`):
						  \`Account One\`: \`account-1\`
						  \`Account Two\`: \`account-2\`
						  \`Account Three\`: \`account-3\`]
					`);
				});
			});

			describe("multi-env warning", () => {
				it("should warn if the wrangler config contains environments but none was specified in the command", async ({
					expect,
				}) => {
					writeWranglerConfig({
						env: {
							test: {},
						},
					});
					mockStdIn.send("the-secret");
					mockPutRequest(expect, { name: "the-key", text: "the-secret" });
					await runWrangler("secret put the-key --name script-name");
					expect(std.warn).toMatchInlineSnapshot(`
						"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mMultiple environments are defined in the Wrangler configuration file, but no target environment was specified for the secret put command.[0m

						  To avoid unintentional changes to the wrong environment, it is recommended to explicitly specify
						  the target environment using the \`-e|--env\` flag or CLOUDFLARE_ENV env variable.
						  If your intention is to use the top-level environment of your configuration simply pass an empty
						  string to the flag to target such environment. For example \`--env=""\`.

						"
					`);
				});

				it("should not warn if the wrangler config contains environments and one was specified in the command", async ({
					expect,
				}) => {
					writeWranglerConfig({
						env: {
							test: {},
						},
					});
					mockStdIn.send("the-secret");
					mockPutRequest(
						expect,
						{ name: "the-key", text: "the-secret" },
						"test"
					);
					await runWrangler("secret put the-key --name script-name -e test");
					expect(std.warn).toMatchInlineSnapshot(`""`);
				});

				it("should not warn if the wrangler config doesn't contain environments and none was specified in the command", async ({
					expect,
				}) => {
					writeWranglerConfig();
					mockStdIn.send("the-secret");
					mockPutRequest(expect, { name: "the-key", text: "the-secret" });
					await runWrangler("secret put the-key --name script-name");
					expect(std.warn).toMatchInlineSnapshot(`""`);
				});

				it("should not warn if the wrangler config contains environments and CLOUDFLARE_ENV is set", async ({
					expect,
				}) => {
					vi.stubEnv("CLOUDFLARE_ENV", "test");
					writeWranglerConfig({
						env: {
							test: {},
						},
					});
					mockStdIn.send("the-secret");
					mockPutRequest(expect, { name: "the-key", text: "the-secret" });
					await runWrangler("secret put the-key --name script-name");
					expect(std.warn).toMatchInlineSnapshot(`""`);
				});

				it('should not warn if --env="" is passed to explicitly target the top-level environment', async ({
					expect,
				}) => {
					writeWranglerConfig({
						env: {
							test: {},
						},
					});
					mockStdIn.send("the-secret");
					mockPutRequest(expect, { name: "the-key", text: "the-secret" });
					await runWrangler('secret put the-key --name script-name --env=""');
					expect(std.warn).toMatchInlineSnapshot(`""`);
				});
			});
		});

		it("should error if the latest version is not deployed", async ({
			expect,
		}) => {
			setIsTTY(true);

			const scriptName = "test-script";

			msw.use(
				http.put(
					`*/accounts/:accountId/workers/scripts/:scriptName/secrets`,
					async ({ params }) => {
						expect(params.accountId).toEqual("some-account-id");
						expect(params.scriptName).toEqual(scriptName);

						// Return our error
						return HttpResponse.json(
							createFetchResult(null, false, [
								{
									code: VERSION_NOT_DEPLOYED_ERR_CODE,
									message: "latest is not deployed",
								},
							])
						);
					},
					{ once: true }
				)
			);

			mockPrompt({
				text: "Enter a secret value:",
				options: { isSecret: true },
				result: `hunter2
				`,
			});

			await expect(runWrangler(`secret put secret-name --name ${scriptName}`))
				.rejects.toThrowErrorMatchingInlineSnapshot(`
				[Error: Secret edit failed. You attempted to modify a secret, but the latest version of your Worker isn't currently deployed.
				This limitation exists to prevent accidental deployment when using Worker versions and secrets together.
				To resolve this, you have two options:
				(1) use the \`wrangler versions secret put\` instead, which allows you to update secrets without deploying; or
				(2) deploy the latest version first, then modify secrets.
				Alternatively, you can use the Cloudflare dashboard to modify secrets and deploy the version.]
			`);
		});
	});

	describe("delete", () => {
		beforeEach(() => {
			setIsTTY(true);
		});
		function mockDeleteRequest(
			expect: ExpectStatic,
			input: {
				scriptName: string;
				secretName: string;
			},
			env?: string
		) {
			msw.use(
				http.delete(
					`*/accounts/:accountId/workers/scripts/:scriptName/secrets/:secretName`,
					({ request, params }) => {
						expect(params.accountId).toEqual("some-account-id");
						expect(params.scriptName).toEqual(
							env ? `script-name-${env}` : "script-name"
						);
						expect(params.secretName).toEqual(input.secretName);
						expect(
							new URL(request.url).searchParams.get("url_encoded")
						).toEqual("true");
						return HttpResponse.json(createFetchResult(null));
					},
					{ once: true }
				)
			);
		}

		it("should error helpfully if pages_build_output_dir is set", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"wrangler.toml",
				TOML.stringify({
					pages_build_output_dir: "public",
					name: "script-name",
				}),
				"utf-8"
			);
			await expect(
				runWrangler("secret delete secret-name")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`
				[Error: It looks like you've run a Workers-specific command in a Pages project.
				For Pages, please run \`wrangler pages secret delete\` instead.]
			`
			);
		});

		it("should delete a secret", async ({ expect }) => {
			mockDeleteRequest(expect, {
				scriptName: "script-name",
				secretName: "the-key",
			});
			mockConfirm({
				text: "Are you sure you want to permanently delete the secret the-key on the Worker script-name?",
				options: { defaultValue: false },
				result: true,
			});
			await runWrangler("secret delete the-key --name script-name");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Deleting the secret the-key on the Worker script-name
				✨ Success! Deleted secret the-key"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should not delete a secret when confirmation is declined interactively", async ({
			expect,
		}) => {
			let deleteRequests = 0;
			msw.use(
				http.delete(
					"*/accounts/:accountId/workers/scripts/:scriptName/secrets/:secretName",
					() => {
						deleteRequests++;
						return HttpResponse.json(createFetchResult(null));
					}
				)
			);
			mockConfirm({
				text: "Are you sure you want to permanently delete the secret the-key on the Worker script-name?",
				options: { defaultValue: false },
				result: false,
			});
			await runWrangler("secret delete the-key --name script-name");
			expect(deleteRequests).toBe(0);
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Aborting. Secret was not deleted."
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should delete a secret without prompting when --force is passed", async ({
			expect,
		}) => {
			mockDeleteRequest(expect, {
				scriptName: "script-name",
				secretName: "the-key",
			});
			await runWrangler("secret delete the-key --name script-name --force");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Deleting the secret the-key on the Worker script-name
				✨ Success! Deleted secret the-key"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		describe("non-interactive", () => {
			beforeEach(() => {
				setIsTTY(false);
			});

			it("should error and not delete a secret in non-interactive mode without --force", async ({
				expect,
			}) => {
				let deleteRequests = 0;
				msw.use(
					http.delete(
						"*/accounts/:accountId/workers/scripts/:scriptName/secrets/:secretName",
						() => {
							deleteRequests++;
							return HttpResponse.json(createFetchResult(null));
						}
					)
				);
				await expect(runWrangler("secret delete the-key --name script-name"))
					.rejects.toThrowErrorMatchingInlineSnapshot(`
					[Error: Cannot permanently delete the secret "the-key" on the Worker "script-name" in non-interactive mode without confirmation.
					Re-run with \`--force\` (\`-y\`) to confirm deletion.]
				`);
				expect(deleteRequests).toBe(0);
			});

			it("should delete a secret in non-interactive mode with --force", async ({
				expect,
			}) => {
				mockDeleteRequest(expect, {
					scriptName: "script-name",
					secretName: "the-key",
				});
				await runWrangler("secret delete the-key --name script-name --force");
				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					🌀 Deleting the secret the-key on the Worker script-name
					✨ Success! Deleted secret the-key"
				`);
				expect(std.err).toMatchInlineSnapshot(`""`);
			});

			it("should delete a secret in non-interactive mode with -y", async ({
				expect,
			}) => {
				mockDeleteRequest(expect, {
					scriptName: "script-name",
					secretName: "the-key",
				});
				await runWrangler("secret delete the-key --name script-name -y");
				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					🌀 Deleting the secret the-key on the Worker script-name
					✨ Success! Deleted secret the-key"
				`);
				expect(std.err).toMatchInlineSnapshot(`""`);
			});
		});

		it("should delete a secret which name includes special characters", async ({
			expect,
		}) => {
			mockDeleteRequest(expect, {
				scriptName: "script-name",
				secretName: "the/key",
			});
			mockConfirm({
				text: "Are you sure you want to permanently delete the secret the/key on the Worker script-name?",
				result: true,
			});
			await runWrangler("secret delete the/key --name script-name");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Deleting the secret the/key on the Worker script-name
				✨ Success! Deleted secret the/key"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should delete a secret", async ({ expect }) => {
			mockDeleteRequest(
				expect,
				{ scriptName: "script-name", secretName: "the-key" },
				"some-env"
			);
			mockConfirm({
				text: "Are you sure you want to permanently delete the secret the-key on the Worker script-name-some-env?",
				result: true,
			});
			await runWrangler(
				"secret delete the-key --name script-name --env some-env"
			);
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Deleting the secret the-key on the Worker script-name-some-env
				✨ Success! Deleted secret the-key"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should error without a script name", async ({ expect }) => {
			let error: Error | undefined;

			try {
				await runWrangler("secret delete the-key");
			} catch (e) {
				error = e as Error;
			}
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				"
			`);
			expect(std.err).toMatchInlineSnapshot(`
				"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mRequired Worker name missing. Please specify the Worker name in your Wrangler configuration file, or pass it as an argument with \`--name <worker-name>\`[0m

				"
			`);
			expect(error).toMatchInlineSnapshot(
				`[Error: Required Worker name missing. Please specify the Worker name in your Wrangler configuration file, or pass it as an argument with \`--name <worker-name>\`]`
			);
		});

		describe("multi-env warning", () => {
			it("should warn if the wrangler config contains environments but none was specified in the command", async ({
				expect,
			}) => {
				writeWranglerConfig({
					env: {
						test: {},
					},
				});
				mockDeleteRequest(expect, {
					scriptName: "script-name",
					secretName: "the-key",
				});
				mockConfirm({
					text: "Are you sure you want to permanently delete the secret the-key on the Worker script-name?",
					result: true,
				});
				await runWrangler("secret delete the-key --name script-name");
				expect(std.warn).toMatchInlineSnapshot(`
					"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mMultiple environments are defined in the Wrangler configuration file, but no target environment was specified for the secret delete command.[0m

					  To avoid unintentional changes to the wrong environment, it is recommended to explicitly specify
					  the target environment using the \`-e|--env\` flag or CLOUDFLARE_ENV env variable.
					  If your intention is to use the top-level environment of your configuration simply pass an empty
					  string to the flag to target such environment. For example \`--env=""\`.

					"
				`);
			});

			it("should not warn if the wrangler config contains environments and one was specified in the command", async ({
				expect,
			}) => {
				writeWranglerConfig({
					env: {
						test: {},
					},
				});
				mockDeleteRequest(
					expect,
					{ scriptName: "script-name", secretName: "the-key" },
					"test"
				);
				mockConfirm({
					text: "Are you sure you want to permanently delete the secret the-key on the Worker script-name-test?",
					result: true,
				});
				await runWrangler("secret delete the-key --name script-name -e test");
				expect(std.warn).toMatchInlineSnapshot(`""`);
			});

			it("should not warn if the wrangler config doesn't contain environments and none was specified in the command", async ({
				expect,
			}) => {
				writeWranglerConfig();
				mockDeleteRequest(expect, {
					scriptName: "script-name",
					secretName: "the-key",
				});
				mockConfirm({
					text: "Are you sure you want to permanently delete the secret the-key on the Worker script-name?",
					result: true,
				});
				await runWrangler("secret delete the-key --name script-name");
				expect(std.warn).toMatchInlineSnapshot(`""`);
			});

			it("should not warn if the wrangler config contains environments and CLOUDFLARE_ENV is set", async ({
				expect,
			}) => {
				vi.stubEnv("CLOUDFLARE_ENV", "test");
				writeWranglerConfig({
					env: {
						test: {},
					},
				});
				mockDeleteRequest(expect, {
					scriptName: "script-name",
					secretName: "the-key",
				});
				mockConfirm({
					text: "Are you sure you want to permanently delete the secret the-key on the Worker script-name?",
					result: true,
				});
				await runWrangler("secret delete the-key --name script-name");
				expect(std.warn).toMatchInlineSnapshot(`""`);
			});

			it('should not warn if --env="" is passed to explicitly target the top-level environment', async ({
				expect,
			}) => {
				writeWranglerConfig({
					env: {
						test: {},
					},
				});
				mockDeleteRequest(expect, {
					scriptName: "script-name",
					secretName: "the-key",
				});
				mockConfirm({
					text: "Are you sure you want to permanently delete the secret the-key on the Worker script-name?",
					result: true,
				});
				await runWrangler('secret delete the-key --name script-name --env=""');
				expect(std.warn).toMatchInlineSnapshot(`""`);
			});
		});
	});

	describe("list", () => {
		beforeEach(() => {
			setIsTTY(true);
		});
		function mockListRequest(
			expect: ExpectStatic,
			input: { scriptName: string },
			env?: string
		) {
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/scripts/:scriptName/secrets`,
					({ params }) => {
						expect(params.accountId).toEqual("some-account-id");
						expect(params.scriptName).toEqual(
							env ? `script-name-${env}` : "script-name"
						);

						return HttpResponse.json(
							createFetchResult([
								{
									name: "the-secret-name",
									type: "secret_text",
								},
							])
						);
					},
					{ once: true }
				)
			);
		}

		it("should error helpfully if pages_build_output_dir is set", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"wrangler.toml",
				TOML.stringify({
					pages_build_output_dir: "public",
					name: "script-name",
				}),
				"utf-8"
			);
			await expect(
				runWrangler("secret list")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`
				[Error: It looks like you've run a Workers-specific command in a Pages project.
				For Pages, please run \`wrangler pages secret list\` instead.]
			`
			);
		});

		it("should list secrets", async ({ expect }) => {
			mockListRequest(expect, { scriptName: "script-name" });
			await runWrangler("secret list --name script-name");
			expect(std.out).toMatchInlineSnapshot(`
				"[
				  {
				    "name": "the-secret-name",
				    "type": "secret_text"
				  }
				]"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should list secrets: wrangler environment", async ({ expect }) => {
			mockListRequest(expect, { scriptName: "script-name" }, "some-env");
			await runWrangler("secret list --name script-name --env some-env");
			expect(std.out).toMatchInlineSnapshot(`
				"[
				  {
				    "name": "the-secret-name",
				    "type": "secret_text"
				  }
				]"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should error without a script name", async ({ expect }) => {
			let error: Error | undefined;
			try {
				await runWrangler("secret list");
			} catch (e) {
				error = e as Error;
			}
			expect(std.out).toMatchInlineSnapshot(`""`);
			expect(std.err).toMatchInlineSnapshot(`
				"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mRequired Worker name missing. Please specify the Worker name in your Wrangler configuration file, or pass it as an argument with \`--name <worker-name>\`[0m

				"
			`);
			expect(error).toMatchInlineSnapshot(
				`[Error: Required Worker name missing. Please specify the Worker name in your Wrangler configuration file, or pass it as an argument with \`--name <worker-name>\`]`
			);
		});

		it("should error if worker is not found (error code 10007)", async ({
			expect,
		}) => {
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/scripts/:scriptName/secrets`,
					() => {
						return HttpResponse.json(
							createFetchResult(null, false, [
								{
									code: WORKER_NOT_FOUND_ERR_CODE,
									message: workerNotFoundErrorMessage,
								},
							])
						);
					},
					{ once: true }
				)
			);
			await expect(
				runWrangler("secret list --name non-existent-worker")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`
				[Error: Worker "non-existent-worker" not found.

				If this is a new Worker, run \`wrangler deploy\` first to create it.
				Otherwise, check that the Worker name is correct and you're logged into the right account.]
			`
			);
		});

		describe("banner tests", () => {
			it("banner if pretty", async ({ expect }) => {
				mockListRequest(expect, { scriptName: "script-name" });
				await runWrangler("secret list --name script-name  --format=pretty");
				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					Secret Name: the-secret-name
					"
				`);
			});
			it("no banner if json", async ({ expect }) => {
				mockListRequest(expect, { scriptName: "script-name" });
				await runWrangler("secret list --name script-name  --format=json");
				expect(std.out).toMatchInlineSnapshot(`
					"[
					  {
					    "name": "the-secret-name",
					    "type": "secret_text"
					  }
					]"
				`);
			});
		});
	});

	describe("bulk", () => {
		const mockBulkRequest = (
			expect: ExpectStatic,
			returnNetworkError = false
		) => {
			msw.use(
				http.patch(
					`*/accounts/:accountId/workers/scripts/:scriptName/secrets-bulk`,
					({ params }) => {
						expect(params.accountId).toEqual("some-account-id");
						if (returnNetworkError) {
							return HttpResponse.error();
						}
						return HttpResponse.json(createFetchResult(null));
					}
				)
			);
		};
		it("should error helpfully if pages_build_output_dir is set", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"wrangler.toml",
				TOML.stringify({
					pages_build_output_dir: "public",
					name: "script-name",
				}),
				"utf-8"
			);
			await expect(
				runWrangler("secret bulk")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`
				[Error: It looks like you've run a Workers-specific command in a Pages project.
				For Pages, please run \`wrangler pages secret bulk\` instead.]
			`
			);
		});

		it("should fail secret bulk w/ no pipe or JSON input", async ({
			expect,
		}) => {
			vi.spyOn(readline, "createInterface").mockImplementation(
				() => null as unknown as Interface
			);
			await runWrangler(`secret bulk --name script-name`);
			expect(std.out).toMatchInlineSnapshot(
				`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "script-name""
			`
			);
			expect(std.err).toMatchInlineSnapshot(`
				"[31mX [41;31m[[41;97mERROR[41;31m][0m [1m🚨 No content found in file, or piped input.[0m

				"
			`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should use secret bulk w/ pipe input", async ({ expect }) => {
			mockReadlineInput(
				JSON.stringify({
					secret1: "secret-value",
					password: "hunter2",
				})
			);
			mockBulkRequest(expect);

			await runWrangler(`secret bulk --name script-name`);
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "script-name"
				✨ Successfully created secret for key: secret1
				✨ Successfully created secret for key: password

				Finished processing secrets file:
				✨ 2 secrets successfully created"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should create secrets from env stdin", async ({ expect }) => {
			mockReadlineInput("SECRET_NAME_1=secret_text\nSECRET_NAME_2=secret_text");
			mockBulkRequest(expect);

			await runWrangler("secret bulk --name script-name");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "script-name"
				✨ Successfully created secret for key: SECRET_NAME_1
				✨ Successfully created secret for key: SECRET_NAME_2

				Finished processing secrets file:
				✨ 2 secrets successfully created"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should create secrets from JSON file", async ({ expect }) => {
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"secret-name-1": "secret_text",
					"secret-name-2": "secret_text",
				})
			);

			mockBulkRequest(expect);

			await runWrangler("secret bulk ./secret.json --name script-name");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "script-name"
				✨ Successfully created secret for key: secret-name-1
				✨ Successfully created secret for key: secret-name-2

				Finished processing secrets file:
				✨ 2 secrets successfully created"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should create secrets from a env file", async ({ expect }) => {
			writeFileSync(
				".env",
				`SECRET_NAME_1=secret_text\nSECRET_NAME_2=secret_text`
			);

			mockBulkRequest(expect);

			await runWrangler("secret bulk ./.env --name script-name");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "script-name"
				✨ Successfully created secret for key: SECRET_NAME_1
				✨ Successfully created secret for key: SECRET_NAME_2

				Finished processing secrets file:
				✨ 2 secrets successfully created"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it.for(["file", "stdin"])(
			"should upload literal dotenv values from %s without process overrides",
			async (source, { expect }) => {
				vi.stubEnv("API_TOKEN", "process-token");
				vi.stubEnv("EMPTY_SECRET", "");
				const contents =
					"API_TOKEN=file-token\nEMPTY_SECRET=file-value\nPASSWORD=pa$word";
				if (source === "file") {
					writeFileSync("secrets.env", contents);
				} else {
					mockReadlineInput(contents);
				}

				let requestBody: unknown;
				msw.use(
					http.patch(
						"*/accounts/:accountId/workers/scripts/:scriptName/secrets-bulk",
						async ({ request }) => {
							requestBody = await request.json();
							return HttpResponse.json(createFetchResult(null));
						}
					)
				);

				await runWrangler(
					`secret bulk ${source === "file" ? "secrets.env " : ""}--name script-name`
				);

				expect(requestBody).toEqual({
					secrets: {
						API_TOKEN: {
							name: "API_TOKEN",
							text: "file-token",
							type: "secret_text",
						},
						EMPTY_SECRET: {
							name: "EMPTY_SECRET",
							text: "file-value",
							type: "secret_text",
						},
						PASSWORD: {
							name: "PASSWORD",
							text: "pa$word",
							type: "secret_text",
						},
					},
				});
			}
		);

		it("should fail if file is not valid JSON", async ({ expect }) => {
			writeFileSync("secret.json", "bad file content");

			await expect(
				runWrangler("secret bulk ./secret.json --name script-name")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: The contents of "./secret.json" is not valid.]`
			);
		});

		it("should fail if JSON file contains a record with non-string values", async ({
			expect,
		}) => {
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"invalid-secret": 999,
				})
			);

			await expect(
				runWrangler("secret bulk ./secret.json --name script-name")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: The value for "invalid-secret" in "./secret.json" is not null or a "string" instead it is of type "number"]`
			);
		});

		it("should fail if JSON stdin contains a record with non-string values", async ({
			expect,
		}) => {
			mockReadlineInput(
				JSON.stringify({
					"invalid-secret": 999,
				})
			);

			await expect(
				runWrangler("secret bulk --name script-name")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: The value for "invalid-secret" in "piped input" is not null or a "string" instead it is of type "number"]`
			);
		});

		it("should count success and network failure on secret bulk", async ({
			expect,
		}) => {
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"secret-name-1": "secret_text",
					"secret-name-2": "secret_text",
					"secret-name-3": "secret_text",
					"secret-name-4": "secret_text",
					"secret-name-5": "secret_text",
					"secret-name-6": "secret_text",
					"secret-name-7": "secret_text",
				})
			);
			mockBulkRequest(expect, true);

			await expect(async () => {
				await runWrangler("secret bulk ./secret.json --name script-name");
			}).rejects.toThrowErrorMatchingInlineSnapshot(
				`[TypeError: Failed to fetch]`
			);

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "script-name"

				🚨 Secrets failed to upload

				[32mIf you think this is a bug then please create an issue at https://github.com/cloudflare/workers-sdk/issues/new/choose[0m"
			`);
			expect(std.err).toMatchInlineSnapshot(`
				"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mFailed to fetch[0m

				"
			`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should handle network failure on secret bulk", async ({ expect }) => {
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"secret-name-1": "secret_text",
					"secret-name-2": "secret_text",
				})
			);
			mockBulkRequest(expect, true);

			await expect(async () => {
				await runWrangler("secret bulk ./secret.json --name script-name");
			}).rejects.toThrowErrorMatchingInlineSnapshot(
				`[TypeError: Failed to fetch]`
			);

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "script-name"

				🚨 Secrets failed to upload

				[32mIf you think this is a bug then please create an issue at https://github.com/cloudflare/workers-sdk/issues/new/choose[0m"
			`);
			expect(std.err).toMatchInlineSnapshot(`
				"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mFailed to fetch[0m

				"
			`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should error if the latest version is not deployed", async ({
			expect,
		}) => {
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"secret-name-1": "secret_text",
				})
			);

			msw.use(
				http.patch(
					`*/accounts/:accountId/workers/scripts/:scriptName/secrets-bulk`,
					async ({ params }) => {
						expect(params.accountId).toEqual("some-account-id");
						expect(params.scriptName).toEqual("script-name");
						return HttpResponse.json(
							createFetchResult(null, false, [
								{
									code: VERSION_NOT_DEPLOYED_ERR_CODE,
									message: "latest is not deployed",
								},
							])
						);
					},
					{ once: true }
				)
			);

			await expect(runWrangler("secret bulk ./secret.json --name script-name"))
				.rejects.toThrowErrorMatchingInlineSnapshot(`
				[Error: Secret edit failed. You attempted to modify a secret, but the latest version of your Worker isn't currently deployed.
				This limitation exists to prevent accidental deployment when using Worker versions and secrets together.
				To resolve this, you have two options:
				(1) use the \`wrangler versions secret bulk\` instead, which allows you to update secrets without deploying; or
				(2) deploy the latest version first, then modify secrets.
				Alternatively, you can use the Cloudflare dashboard to modify secrets and deploy the version.]
			`);
		});

		it("should rewrite the logpush/tail_consumers settings error when the latest version is not deployed", async ({
			expect,
		}) => {
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"secret-name-1": "secret_text",
				})
			);

			msw.use(
				http.patch(
					`*/accounts/:accountId/workers/scripts/:scriptName/secrets-bulk`,
					async ({ params }) => {
						expect(params.accountId).toEqual("some-account-id");
						return HttpResponse.json(
							createFetchResult(null, false, [
								{
									code: VERSION_SETTINGS_NOT_DEPLOYED_ERR_CODE,
									message:
										"Script edit failed. You attempted to deploy the latest version with modified settings, but the latest version isn't currently deployed.",
								},
							])
						);
					},
					{ once: true }
				)
			);

			await expect(
				runWrangler("secret bulk ./secret.json --name script-name")
			).rejects.toThrow(/wrangler versions secret bulk/);
		});

		it("throws a meaningful error", async ({ expect }) => {
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"secret-name-1": "secret_text",
					"secret-name-2": "secret_text",
				})
			);

			msw.use(
				http.patch(
					`*/accounts/:accountId/workers/scripts/:scriptName/secrets-bulk`,
					({ params }) => {
						expect(params.accountId).toEqual("some-account-id");
						return HttpResponse.json(
							createFetchResult(null, false, [
								{
									message: "This is a helpful error",
									code: 1,
								},
							])
						);
					}
				)
			);

			await expect(async () => {
				await runWrangler("secret bulk ./secret.json --name script-name");
			}).rejects.toThrowErrorMatchingInlineSnapshot(
				`[APIError: A request to the Cloudflare API (/accounts/some-account-id/workers/scripts/script-name/secrets-bulk) failed.]`
			);

			expect(std).toMatchInlineSnapshot(`
				{
				  "debug": "",
				  "err": "[31mX [41;31m[[41;97mERROR[41;31m][0m [1mA request to the Cloudflare API (/accounts/some-account-id/workers/scripts/script-name/secrets-bulk) failed.[0m

				  This is a helpful error [code: 1]

				  If you think this is a bug, please open an issue at:
				  [4mhttps://github.com/cloudflare/workers-sdk/issues/new/choose[0m

				",
				  "info": "",
				  "out": "
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "script-name"

				🚨 Secrets failed to upload
				",
				  "warn": "",
				}
			`);
		});

		it("should only send provided secrets via secrets-bulk endpoint", async ({
			expect,
		}) => {
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"secret-name-2": "secret_text",
					"secret-name-3": "secret_text",
					"secret-name-4": "",
				})
			);

			msw.use(
				http.patch(
					`*/accounts/:accountId/workers/scripts/:scriptName/secrets-bulk`,
					async ({ request, params }) => {
						expect(params.accountId).toEqual("some-account-id");

						// The new endpoint uses JSON Merge Patch, not FormData
						const patchBody = (await request.json()) as {
							secrets: Record<string, unknown>;
						};

						// Only the provided secrets should be in the body under "secrets" —
						// the API handles preserving existing secrets and non-secret bindings
						expect(patchBody).toEqual({
							secrets: {
								"secret-name-2": {
									name: "secret-name-2",
									text: "secret_text",
									type: "secret_text",
								},
								"secret-name-3": {
									name: "secret-name-3",
									text: "secret_text",
									type: "secret_text",
								},
								"secret-name-4": {
									name: "secret-name-4",
									text: "",
									type: "secret_text",
								},
							},
						});

						return HttpResponse.json(createFetchResult(null));
					}
				)
			);

			await runWrangler("secret bulk ./secret.json --name script-name");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "script-name"
				✨ Successfully created secret for key: secret-name-2
				✨ Successfully created secret for key: secret-name-3
				✨ Successfully created secret for key: secret-name-4

				Finished processing secrets file:
				✨ 3 secrets successfully created"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should send null values to delete secrets via secrets-bulk endpoint", async ({
			expect,
		}) => {
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"secret-to-create": "new-value",
					"secret-to-update": "updated-value",
					"secret-to-delete": null,
				})
			);

			msw.use(
				http.patch(
					`*/accounts/:accountId/workers/scripts/:scriptName/secrets-bulk`,
					async ({ request, params }) => {
						expect(params.accountId).toEqual("some-account-id");

						const patchBody = (await request.json()) as {
							secrets: Record<string, unknown>;
						};

						// Secrets with values are sent as SecretBindingUpload objects,
						// secrets set to null are sent as null (RFC 7396 delete)
						expect(patchBody).toEqual({
							secrets: {
								"secret-to-create": {
									name: "secret-to-create",
									text: "new-value",
									type: "secret_text",
								},
								"secret-to-update": {
									name: "secret-to-update",
									text: "updated-value",
									type: "secret_text",
								},
								"secret-to-delete": null,
							},
						});

						return HttpResponse.json(createFetchResult(null));
					}
				)
			);

			await runWrangler("secret bulk ./secret.json --name script-name");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "script-name"
				💥 Successfully deleted secret for key: secret-to-delete
				✨ Successfully created secret for key: secret-to-create
				✨ Successfully created secret for key: secret-to-update

				Finished processing secrets file:
				💥 1 secrets successfully deleted
				✨ 2 secrets successfully created"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should show no-op message when bulk input has no secrets", async ({
			expect,
		}) => {
			writeFileSync("secret.json", JSON.stringify({}));

			mockBulkRequest(expect);

			await runWrangler("secret bulk ./secret.json --name script-name");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "script-name"

				Finished processing secrets file:
				No secrets were created or deleted"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should, in interactive mode, ask to create a new Worker if no Worker is found under the provided name", async ({
			expect,
		}) => {
			setIsTTY(true);
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"secret-name-1": "secret_text",
					"secret-name-2": "secret_text",
				})
			);
			mockNoWorkerFound({ isBulk: true });
			mockConfirm({
				text: `There doesn't seem to be a Worker called "non-existent-worker". Do you want to create a new Worker with that name and add secrets to it?`,
				options: { defaultValue: false },
				result: false,
			});

			await runWrangler("secret bulk ./secret.json --name non-existent-worker");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "non-existent-worker"
				Aborting. No secrets added."
			`);
		});

		it("should, in interactive mode, create a new Worker if no Worker is found under the provided name and confirmed", async ({
			expect,
		}) => {
			setIsTTY(true);
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"secret-name-1": "secret_text",
					"secret-name-2": "secret_text",
				})
			);
			mockBulkRequest(expect); // Success case (base).
			mockNoWorkerFound({ isBulk: true }); // Not found case (override, once).
			msw.use(
				http.put(
					"*/accounts/:accountId/workers/scripts/:name",
					async ({ params }) => {
						expect(params.name).toEqual("non-existent-worker");
						return HttpResponse.json(createFetchResult({ name: params.name }));
					},
					{ once: true }
				)
			);
			mockConfirm({
				text: `There doesn't seem to be a Worker called "non-existent-worker". Do you want to create a new Worker with that name and add secrets to it?`,
				options: { defaultValue: false },
				result: true,
			});

			await runWrangler("secret bulk ./secret.json --name non-existent-worker");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "non-existent-worker"
				🌀 Creating new Worker "non-existent-worker"...
				✨ Successfully created secret for key: secret-name-1
				✨ Successfully created secret for key: secret-name-2

				Finished processing secrets file:
				✨ 2 secrets successfully created"
			`);
		});

		it("should, in non-interactive mode, error and not create a new worker if no worker is found under the provided name", async ({
			expect,
		}) => {
			setIsTTY(false);
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"secret-name-1": "secret_text",
					"secret-name-2": "secret_text",
				})
			);
			mockNoWorkerFound({ isBulk: true });
			let createDraftWorkerRequests = 0;
			msw.use(
				http.put("*/accounts/:accountId/workers/scripts/:name", async () => {
					createDraftWorkerRequests++;
					return HttpResponse.json(createFetchResult(null));
				})
			);

			await expect(
				runWrangler("secret bulk ./secret.json --name non-existent-worker")
			).rejects.toThrowErrorMatchingInlineSnapshot(`
				[Error: Worker "non-existent-worker" not found.

				Wrangler will not automatically create a new Worker in non-interactive mode.
				If this is a new Worker, deploy it first with \`wrangler deploy\` (or \`wrangler deploy --secrets-file <path>\`).
				Otherwise, check that the Worker name is correct and you're logged into the right account.]
			`);
			expect(createDraftWorkerRequests).toBe(0);
		});

		it("should not create a new worker for delete-only bulk input when the worker is not found", async ({
			expect,
		}) => {
			setIsTTY(false);
			writeFileSync(
				"secret.json",
				JSON.stringify({
					"secret-to-delete": null,
				})
			);

			mockNoWorkerFound({ isBulk: true });
			const createDraftWorkerRequests = { count: 0 };
			msw.use(
				http.put("*/accounts/:accountId/workers/scripts/:name", async () => {
					createDraftWorkerRequests.count++;
					return HttpResponse.json(createFetchResult(null));
				})
			);

			await expect(
				runWrangler("secret bulk ./secret.json --name non-existent-worker")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[APIError: A request to the Cloudflare API (/accounts/some-account-id/workers/scripts/non-existent-worker/secrets-bulk) failed.]`
			);

			expect(createDraftWorkerRequests.count).toBe(0);
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				🌀 Processing the secrets for the Worker "non-existent-worker"

				🚨 Secrets failed to upload
				"
			`);
			expect(std.err).toMatchInlineSnapshot(`
				"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mA request to the Cloudflare API (/accounts/some-account-id/workers/scripts/non-existent-worker/secrets-bulk) failed.[0m

				  This Worker does not exist on your account. [code: 10007]

				  If you think this is a bug, please open an issue at:
				  [4mhttps://github.com/cloudflare/workers-sdk/issues/new/choose[0m

				"
			`);
		});

		describe("multi-env warning", () => {
			it("should warn if the wrangler config contains environments but none was specified in the command", async ({
				expect,
			}) => {
				writeWranglerConfig({
					name: "test-name",
					main: "./index.js",
					env: {
						test: {},
					},
				});
				writeFileSync("secret.json", JSON.stringify({}));

				mockBulkRequest(expect);

				await runWrangler("secret bulk ./secret.json --name script-name");
				expect(std.warn).toMatchInlineSnapshot(`
					"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mMultiple environments are defined in the Wrangler configuration file, but no target environment was specified for the secret bulk command.[0m

					  To avoid unintentional changes to the wrong environment, it is recommended to explicitly specify
					  the target environment using the \`-e|--env\` flag or CLOUDFLARE_ENV env variable.
					  If your intention is to use the top-level environment of your configuration simply pass an empty
					  string to the flag to target such environment. For example \`--env=""\`.

					"
				`);
			});

			it("should not warn if the wrangler config contains environments and one was specified in the command", async ({
				expect,
			}) => {
				writeWranglerConfig({
					name: "test-name",
					main: "./index.js",
					env: {
						test: {},
					},
				});
				writeFileSync("secret.json", JSON.stringify({}));

				mockBulkRequest(expect);

				await runWrangler(
					"secret bulk ./secret.json --name script-name -e test"
				);
				expect(std.warn).toMatchInlineSnapshot(`""`);
			});

			it("should not warn if the wrangler config doesn't contain environments and none was specified in the command", async ({
				expect,
			}) => {
				writeWranglerConfig({
					name: "test-name",
					main: "./index.js",
				});
				writeFileSync("secret.json", JSON.stringify({}));

				mockBulkRequest(expect);

				await runWrangler("secret bulk ./secret.json --name script-name");
				expect(std.warn).toMatchInlineSnapshot(`""`);
			});

			it("should not warn if the wrangler config contains environments and CLOUDFLARE_ENV is set", async ({
				expect,
			}) => {
				vi.stubEnv("CLOUDFLARE_ENV", "test");
				writeWranglerConfig({
					name: "test-name",
					main: "./index.js",
					env: {
						test: {},
					},
				});
				writeFileSync("secret.json", JSON.stringify({}));

				mockBulkRequest(expect);

				await runWrangler("secret bulk ./secret.json --name script-name");
				expect(std.warn).toMatchInlineSnapshot(`""`);
			});

			it('should not warn if --env="" is passed to explicitly target the top-level environment', async ({
				expect,
			}) => {
				writeWranglerConfig({
					name: "test-name",
					main: "./index.js",
					env: {
						test: {},
					},
				});
				writeFileSync("secret.json", JSON.stringify({}));

				mockBulkRequest(expect);

				await runWrangler(
					'secret bulk ./secret.json --name script-name --env=""'
				);
				expect(std.warn).toMatchInlineSnapshot(`""`);
			});
		});
	});
});
