import {
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { getPackageManager } from "../package-manager";
import { updateCheck } from "../update-check";
import { logPossibleBugMessage } from "../utils/logPossibleBugMessage";
import { endEventLoop } from "./helpers/end-event-loop";
import { mockConsoleMethods } from "./helpers/mock-console";
import { clearDialogs } from "./helpers/mock-dialogs";
import { runWrangler } from "./helpers/run-wrangler";
import { writeWorkerSource } from "./helpers/write-worker-source";
import type { PackageManager } from "../package-manager";
import type { Mock } from "vitest";

describe("wrangler", () => {
	let mockPackageManager: PackageManager;
	runInTempDir();

	beforeEach(() => {
		mockPackageManager = {
			cwd: process.cwd(),
			// @ts-expect-error we're making a fake package manager here
			type: "mockpm",
			addDevDeps: vi.fn(),
			install: vi.fn(),
		};
		(getPackageManager as Mock).mockResolvedValue(mockPackageManager);
	});

	afterEach(() => {
		clearDialogs();
	});

	const std = mockConsoleMethods();

	describe("no command", () => {
		it("should display a list of available commands", async ({ expect }) => {
			await runWrangler();

			expect(std.out).toMatchInlineSnapshot(`
				"wrangler

				COMMANDS
				  wrangler docs [search..]        📚 Open Wrangler's command documentation in your browser
				  wrangler complete [shell]       ⌨️ Generate and handle shell completions

				  wrangler email                  Manage Cloudflare Email services [open beta]

				ACCOUNT
				  wrangler auth                   🔐 Manage authentication
				  wrangler login                  🔓 Login to Cloudflare
				  wrangler logout                 🚪 Logout from Cloudflare
				  wrangler whoami                 🕵️ Retrieve your user information

				COMPUTE & AI
				  wrangler agent-memory           🧠 Manage Agent Memory namespaces [private beta]
				  wrangler ai                     🤖 Manage AI models
				  wrangler ai-search              🔍 Manage AI Search instances [open beta]
				  wrangler browser                🌐 Manage Browser Run sessions [open beta]
				  wrangler containers             📦 Manage Containers
				  wrangler delete [name]          🗑️ Delete a Worker from Cloudflare
				  wrangler deploy [path]          🆙 Deploy a Worker to Cloudflare
				  wrangler deployments            🚢 List and view the current and past deployments for your Worker
				  wrangler dev [script]           👂 Start a local server for developing your Worker
				  wrangler dispatch-namespace     🏗️ Manage dispatch namespaces
				  wrangler flagship               🚩 Manage Flagship apps and feature flags [open beta]
				  wrangler init [name]            📥 Download an existing Worker for local development
				  wrangler pages                  ⚡️ Configure Cloudflare Pages
				  wrangler preview [script]       👀 Create a Preview deployment of the current Worker [open beta]
				  wrangler queues                 📬 Manage Workers Queues
				  wrangler rollback [version-id]  🔙 Rollback a deployment for a Worker
				  wrangler secret                 🤫 Generate a secret that can be referenced in a Worker
				  wrangler setup                  🪄 Setup a project to work on Cloudflare
				  wrangler tail [worker]          🦚 Start a log tailing session for a Worker
				  wrangler triggers               🎯 Updates the triggers of your current deployment [experimental]
				  wrangler types [path]           📝 Generate types from your Worker configuration
				  wrangler versions               🫧 List, view, upload and deploy Versions of your Worker to Cloudflare
				  wrangler vpc                    🌐 Manage VPC [open beta]
				  wrangler workflows              🔁 Manage Workflows

				STORAGE & DATABASES
				  wrangler artifacts              🧱 Manage Artifacts namespaces and repos [open beta]
				  wrangler basin                  🏞️ Manage Basin products
				  wrangler d1                     🗄️ Manage Workers D1 databases
				  wrangler hyperdrive             🚀 Manage Hyperdrive databases
				  wrangler k2                     ⛰️ Manage K2 streams [open beta]
				  wrangler kv                     🗂️ Manage Workers KV Namespaces
				  wrangler r2                     📦 Manage R2 buckets & objects
				  wrangler secrets-store          🔐 Manage the Secrets Store [open beta]
				  wrangler vectorize              🧮 Manage Vectorize indexes

				NETWORKING & SECURITY
				  wrangler cert                   🪪 Manage client mTLS certificates and CA certificate chains used for secured connections [open beta]
				  wrangler mtls-certificate       🪪 Manage certificates used for mTLS connections
				  wrangler tunnel                 🚇 Manage Cloudflare Tunnels [experimental]
				  wrangler turnstile              🛡️ Manage Turnstile widgets [alpha]

				GLOBAL FLAGS
				  -c, --config          Path to Wrangler configuration file  [string]
				      --cwd             Run as if Wrangler was started in the specified directory instead of the current working directory  [string]
				  -e, --env             Environment to use for operations, and for selecting .env and .dev.vars files  [string]
				      --env-file        Path to an .env file to load - can be specified multiple times - values from earlier files are overridden by values in later files  [array]
				  -h, --help            Show help  [boolean]
				      --install-skills  Install Cloudflare skills for detected AI coding agents before running the command  [boolean] [default: false]
				      --profile         Use a specific auth profile  [string]
				  -v, --version         Show version number  [boolean]

				Please report any issues to https://github.com/cloudflare/workers-sdk/issues/new/choose"
			`);

			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should not require temporary terms acceptance before root help", async ({
			expect,
		}) => {
			await runWrangler("--help --temporary");

			expect(std.out).toContain("wrangler");
			expect(std.out).toContain("COMMANDS");
			expect(std.err).toMatchInlineSnapshot(`""`);
		});
	});

	describe("dev --test-scheduled help", () => {
		it.for([
			"dev --help",
			"dev --local --help",
			"dev --no-remote --help",
			"dev --remote=false --help",
			"dev --remote false --help",
			"dev -r=false --help",
			"dev --help -- --remote",
			"dev --name=--remote --help",
		])(
			"points to the reserved local route: %s",
			async (command, { expect }) => {
				await runWrangler(command);

				const help = std.out.replace(/\s+/g, " ");
				expect(help).toContain(
					"--test-scheduled Test scheduled events at /cdn-cgi/local/scheduled"
				);
				expect(help).not.toContain("/__scheduled");
			}
		);

		it.for([
			"dev --remote --help",
			"dev --help --remote",
			"dev -r --help",
			"dev --remote=true --help",
			"dev --remote true --help",
		])(
			"points to the remote middleware route: %s",
			async (command, { expect }) => {
				await runWrangler(command);

				const help = std.out.replace(/\s+/g, " ");
				expect(help).toContain(
					"--test-scheduled Test scheduled events at /__scheduled"
				);
				expect(help).not.toContain("/cdn-cgi/local/scheduled");
			}
		);
	});

	describe("--temporary", () => {
		it("is rejected on commands that don't opt in", async ({ expect }) => {
			await expect(runWrangler("whoami --temporary")).rejects.toThrow(
				/Unknown argument: temporary/
			);
		});
	});

	describe("invalid command", () => {
		it("should display an error", async ({ expect }) => {
			await expect(
				runWrangler("invalid-command")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Unknown argument: invalid-command]`
			);

			expect(std.out).toMatchInlineSnapshot(`
				"
				wrangler

				COMMANDS
				  wrangler docs [search..]        📚 Open Wrangler's command documentation in your browser
				  wrangler complete [shell]       ⌨️ Generate and handle shell completions

				  wrangler email                  Manage Cloudflare Email services [open beta]

				ACCOUNT
				  wrangler auth                   🔐 Manage authentication
				  wrangler login                  🔓 Login to Cloudflare
				  wrangler logout                 🚪 Logout from Cloudflare
				  wrangler whoami                 🕵️ Retrieve your user information

				COMPUTE & AI
				  wrangler agent-memory           🧠 Manage Agent Memory namespaces [private beta]
				  wrangler ai                     🤖 Manage AI models
				  wrangler ai-search              🔍 Manage AI Search instances [open beta]
				  wrangler browser                🌐 Manage Browser Run sessions [open beta]
				  wrangler containers             📦 Manage Containers
				  wrangler delete [name]          🗑️ Delete a Worker from Cloudflare
				  wrangler deploy [path]          🆙 Deploy a Worker to Cloudflare
				  wrangler deployments            🚢 List and view the current and past deployments for your Worker
				  wrangler dev [script]           👂 Start a local server for developing your Worker
				  wrangler dispatch-namespace     🏗️ Manage dispatch namespaces
				  wrangler flagship               🚩 Manage Flagship apps and feature flags [open beta]
				  wrangler init [name]            📥 Download an existing Worker for local development
				  wrangler pages                  ⚡️ Configure Cloudflare Pages
				  wrangler preview [script]       👀 Create a Preview deployment of the current Worker [open beta]
				  wrangler queues                 📬 Manage Workers Queues
				  wrangler rollback [version-id]  🔙 Rollback a deployment for a Worker
				  wrangler secret                 🤫 Generate a secret that can be referenced in a Worker
				  wrangler setup                  🪄 Setup a project to work on Cloudflare
				  wrangler tail [worker]          🦚 Start a log tailing session for a Worker
				  wrangler triggers               🎯 Updates the triggers of your current deployment [experimental]
				  wrangler types [path]           📝 Generate types from your Worker configuration
				  wrangler versions               🫧 List, view, upload and deploy Versions of your Worker to Cloudflare
				  wrangler vpc                    🌐 Manage VPC [open beta]
				  wrangler workflows              🔁 Manage Workflows

				STORAGE & DATABASES
				  wrangler artifacts              🧱 Manage Artifacts namespaces and repos [open beta]
				  wrangler basin                  🏞️ Manage Basin products
				  wrangler d1                     🗄️ Manage Workers D1 databases
				  wrangler hyperdrive             🚀 Manage Hyperdrive databases
				  wrangler k2                     ⛰️ Manage K2 streams [open beta]
				  wrangler kv                     🗂️ Manage Workers KV Namespaces
				  wrangler r2                     📦 Manage R2 buckets & objects
				  wrangler secrets-store          🔐 Manage the Secrets Store [open beta]
				  wrangler vectorize              🧮 Manage Vectorize indexes

				NETWORKING & SECURITY
				  wrangler cert                   🪪 Manage client mTLS certificates and CA certificate chains used for secured connections [open beta]
				  wrangler mtls-certificate       🪪 Manage certificates used for mTLS connections
				  wrangler tunnel                 🚇 Manage Cloudflare Tunnels [experimental]
				  wrangler turnstile              🛡️ Manage Turnstile widgets [alpha]

				GLOBAL FLAGS
				  -c, --config          Path to Wrangler configuration file  [string]
				      --cwd             Run as if Wrangler was started in the specified directory instead of the current working directory  [string]
				  -e, --env             Environment to use for operations, and for selecting .env and .dev.vars files  [string]
				      --env-file        Path to an .env file to load - can be specified multiple times - values from earlier files are overridden by values in later files  [array]
				  -h, --help            Show help  [boolean]
				      --install-skills  Install Cloudflare skills for detected AI coding agents before running the command  [boolean] [default: false]
				      --profile         Use a specific auth profile  [string]
				  -v, --version         Show version number  [boolean]

				Please report any issues to https://github.com/cloudflare/workers-sdk/issues/new/choose"
			`);
			expect(std.err).toMatchInlineSnapshot(`
			        "[31mX [41;31m[[41;97mERROR[41;31m][0m [1mUnknown argument: invalid-command[0m

			        "
		      `);
		});

		it("should display an error even with --help flag", async ({ expect }) => {
			await expect(
				runWrangler("invalid-command --help")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Unknown argument: invalid-command]`
			);

			expect(std.err).toContain("Unknown argument: invalid-command");

			// Make sure the root help menu being rendered by checking for command category titles
			expect(std.out).toContain("wrangler");
			expect(std.out).toContain("COMMANDS");
			expect(std.out).toContain("ACCOUNT");
		});
	});

	describe("command typo suggestions", () => {
		it("should suggest 'whoami' when user types 'whoamio'", async ({
			expect,
		}) => {
			await expect(
				runWrangler("whoamio")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Unknown argument: whoamio]`
			);

			expect(std.err).toContain("Unknown argument: whoamio");
			expect(std.info).toContain('Did you mean "wrangler whoami"?');
		});

		it("should suggest 'deploy' when user types 'delpoy'", async ({
			expect,
		}) => {
			await expect(
				runWrangler("delpoy")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Unknown argument: delpoy]`
			);

			expect(std.err).toContain("Unknown argument: delpoy");
			expect(std.info).toContain('Did you mean "wrangler deploy"?');
		});

		it("should not suggest anything for a completely unrelated command", async ({
			expect,
		}) => {
			await expect(
				runWrangler("xyzzy")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Unknown argument: xyzzy]`
			);

			expect(std.err).toContain("Unknown argument: xyzzy");
			expect(std.info).not.toContain("Did you mean");
		});

		it("should suggest a command even with --help flag", async ({ expect }) => {
			await expect(
				runWrangler("whoamio --help")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Unknown argument: whoamio]`
			);

			expect(std.err).toContain("Unknown argument: whoamio");
			expect(std.info).toContain('Did you mean "wrangler whoami"?');

			// The suggestion should appear exactly once (not duplicated between
			// the --help path in index.ts and the error handler)
			expect(std.info.match(/Did you mean/g)).toHaveLength(1);
		});

		it("should suggest a subcommand for 'kv namespase'", async ({ expect }) => {
			await expect(runWrangler("kv namespase")).rejects.toThrow(
				/Unknown argument/
			);

			expect(std.info).toContain('Did you mean "wrangler kv namespace"?');
		});

		it("should suggest a nested subcommand for 'kv namespace craete'", async ({
			expect,
		}) => {
			await expect(runWrangler("kv namespace craete")).rejects.toThrow(
				/Unknown argument/
			);

			expect(std.info).toContain(
				'Did you mean "wrangler kv namespace create"?'
			);
		});

		it("should preserve trailing args in suggestion for 'kv namespase create'", async ({
			expect,
		}) => {
			await expect(runWrangler("kv namespase create")).rejects.toThrow(
				/Unknown argument/
			);

			expect(std.info).toContain(
				'Did you mean "wrangler kv namespace create"?'
			);
		});

		it("should not suggest a subcommand for a completely unrelated subcommand", async ({
			expect,
		}) => {
			await expect(runWrangler("kv xyzzy")).rejects.toThrow(/Unknown argument/);

			expect(std.info).not.toContain("Did you mean");
		});

		it("should suggest 'whoami' when user types 'who-am-i'", async ({
			expect,
		}) => {
			await expect(
				runWrangler("who-am-i")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Unknown argument: who-am-i]`
			);

			expect(std.err).toContain("Unknown argument: who-am-i");
			expect(std.info).toContain('Did you mean "wrangler whoami"?');
		});

		it("should suggest 'login' when user types 'log-in'", async ({
			expect,
		}) => {
			await expect(
				runWrangler("log-in")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Unknown argument: log-in]`
			);

			expect(std.err).toContain("Unknown argument: log-in");
			expect(std.info).toContain('Did you mean "wrangler login"?');
		});

		it("should suggest 'logout' when user types 'log-out'", async ({
			expect,
		}) => {
			await expect(
				runWrangler("log-out")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Unknown argument: log-out]`
			);

			expect(std.err).toContain("Unknown argument: log-out");
			expect(std.info).toContain('Did you mean "wrangler logout"?');
		});
	});

	describe("invalid flag on valid command", () => {
		it("should display command-specific help for unknown flag", async ({
			expect,
		}) => {
			await expect(
				runWrangler("types --invalid-flag-xyz")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Unknown arguments: invalid-flag-xyz, invalidFlagXyz]`
			);

			expect(std.err).toContain("Unknown arguments: invalid-flag-xyz");

			// Make sure the command-level help menu being rendered by checking command category titles don't exist
			expect(std.out).toContain("wrangler types");
			expect(std.out).toContain(
				"Generate types from your Worker configuration"
			);
			expect(std.out).not.toContain("ACCOUNT");
		});
	});

	describe("global options", () => {
		it("should display an error if duplicated --env or --config arguments are provided", async ({
			expect,
		}) => {
			await expect(
				runWrangler("--env prod -e prod")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: The argument "--env" expects a single value, but received multiple: ["prod","prod"].]`
			);

			await expect(
				runWrangler("--config=wrangler.toml -c example")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: The argument "--config" expects a single value, but received multiple: ["wrangler.toml","example"].]`
			);
		});

		it("should change cwd with --cwd", async ({ expect }) => {
			const spy = vi.spyOn(process, "chdir").mockImplementation(() => {});
			await runWrangler("--cwd /path");
			expect(process.chdir).toHaveBeenCalledTimes(1);
			expect(process.chdir).toHaveBeenCalledWith("/path");
			spy.mockRestore();
		});
	});

	describe("subcommand implicit help ran on incomplete command execution", () => {
		it("no subcommand for 'secret' should display a list of available subcommands", async ({
			expect,
		}) => {
			await runWrangler("secret");
			await endEventLoop();
			expect(std.out).toMatchInlineSnapshot(`
				"wrangler secret

				🤫 Generate a secret that can be referenced in a Worker

				COMMANDS
				  wrangler secret put <key>     Create or update a secret for a Worker
				  wrangler secret delete <key>  Delete a secret from a Worker
				  wrangler secret list          List all secrets for a Worker
				  wrangler secret bulk [file]   Create, update, or delete multiple secrets for a Worker in a single request, with up to 100 secrets per command.

				GLOBAL FLAGS
				  -c, --config          Path to Wrangler configuration file  [string]
				      --cwd             Run as if Wrangler was started in the specified directory instead of the current working directory  [string]
				  -e, --env             Environment to use for operations, and for selecting .env and .dev.vars files  [string]
				      --env-file        Path to an .env file to load - can be specified multiple times - values from earlier files are overridden by values in later files  [array]
				  -h, --help            Show help  [boolean]
				      --install-skills  Install Cloudflare skills for detected AI coding agents before running the command  [boolean] [default: false]
				      --profile         Use a specific auth profile  [string]
				  -v, --version         Show version number  [boolean]"
			`);
		});

		it("no subcommand 'kv namespace' should display a list of available subcommands", async ({
			expect,
		}) => {
			await runWrangler("kv namespace");
			await endEventLoop();
			expect(std.out).toMatchInlineSnapshot(`
				"wrangler kv namespace

				Interact with your Workers KV Namespaces

				COMMANDS
				  wrangler kv namespace create <namespace>  Create a new namespace
				  wrangler kv namespace list                Output a list of all KV namespaces associated with your account id
				  wrangler kv namespace delete [namespace]  Delete a given namespace.
				  wrangler kv namespace rename [old-name]   Rename a KV namespace

				GLOBAL FLAGS
				  -c, --config          Path to Wrangler configuration file  [string]
				      --cwd             Run as if Wrangler was started in the specified directory instead of the current working directory  [string]
				  -e, --env             Environment to use for operations, and for selecting .env and .dev.vars files  [string]
				      --env-file        Path to an .env file to load - can be specified multiple times - values from earlier files are overridden by values in later files  [array]
				  -h, --help            Show help  [boolean]
				      --install-skills  Install Cloudflare skills for detected AI coding agents before running the command  [boolean] [default: false]
				      --profile         Use a specific auth profile  [string]
				  -v, --version         Show version number  [boolean]"
			`);
		});

		it("no subcommand 'kv key' should display a list of available subcommands", async ({
			expect,
		}) => {
			await runWrangler("kv key");
			await endEventLoop();
			expect(std.out).toMatchInlineSnapshot(`
				"wrangler kv key

				Individually manage Workers KV key-value pairs

				COMMANDS
				  wrangler kv key put <key> [value]  Write a single key/value pair to the given namespace
				  wrangler kv key list               Output a list of all keys in a given namespace
				  wrangler kv key get <key>          Read a single value by key from the given namespace
				  wrangler kv key delete <key>       Remove a single key value pair from the given namespace

				GLOBAL FLAGS
				  -c, --config          Path to Wrangler configuration file  [string]
				      --cwd             Run as if Wrangler was started in the specified directory instead of the current working directory  [string]
				  -e, --env             Environment to use for operations, and for selecting .env and .dev.vars files  [string]
				      --env-file        Path to an .env file to load - can be specified multiple times - values from earlier files are overridden by values in later files  [array]
				  -h, --help            Show help  [boolean]
				      --install-skills  Install Cloudflare skills for detected AI coding agents before running the command  [boolean] [default: false]
				      --profile         Use a specific auth profile  [string]
				  -v, --version         Show version number  [boolean]"
			`);
		});

		it("no subcommand 'kv bulk' should display a list of available subcommands", async ({
			expect,
		}) => {
			await runWrangler("kv bulk");
			await endEventLoop();
			expect(std.out).toMatchInlineSnapshot(`
				"wrangler kv bulk

				Interact with multiple Workers KV key-value pairs at once

				COMMANDS
				  wrangler kv bulk get <filename>     Gets multiple key-value pairs from a namespace [open beta]
				  wrangler kv bulk put <filename>     Upload multiple key-value pairs to a namespace
				  wrangler kv bulk delete <filename>  Delete multiple key-value pairs from a namespace

				GLOBAL FLAGS
				  -c, --config          Path to Wrangler configuration file  [string]
				      --cwd             Run as if Wrangler was started in the specified directory instead of the current working directory  [string]
				  -e, --env             Environment to use for operations, and for selecting .env and .dev.vars files  [string]
				      --env-file        Path to an .env file to load - can be specified multiple times - values from earlier files are overridden by values in later files  [array]
				  -h, --help            Show help  [boolean]
				      --install-skills  Install Cloudflare skills for detected AI coding agents before running the command  [boolean] [default: false]
				      --profile         Use a specific auth profile  [string]
				  -v, --version         Show version number  [boolean]"
			`);
		});

		it("no subcommand 'r2' should display a list of available subcommands", async ({
			expect,
		}) => {
			await runWrangler("r2");
			await endEventLoop();
			expect(std.out).toMatchInlineSnapshot(`
				"wrangler r2

				📦 Manage R2 buckets & objects

				COMMANDS
				  wrangler r2 object  Manage R2 objects
				  wrangler r2 bucket  Manage R2 buckets

				GLOBAL FLAGS
				  -c, --config          Path to Wrangler configuration file  [string]
				      --cwd             Run as if Wrangler was started in the specified directory instead of the current working directory  [string]
				  -e, --env             Environment to use for operations, and for selecting .env and .dev.vars files  [string]
				      --env-file        Path to an .env file to load - can be specified multiple times - values from earlier files are overridden by values in later files  [array]
				  -h, --help            Show help  [boolean]
				      --install-skills  Install Cloudflare skills for detected AI coding agents before running the command  [boolean] [default: false]
				      --profile         Use a specific auth profile  [string]
				  -v, --version         Show version number  [boolean]"
			`);
		});
	});

	it("build should run `deploy --dry-run --outdir`", async ({ expect }) => {
		writeWranglerConfig({
			main: "index.js",
		});
		writeWorkerSource();
		await runWrangler("build");
		await endEventLoop();
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			No bindings found.
			--dry-run: exiting now."
		`);
	});

	describe("logPossibleBugMessage()", () => {
		it("should display a 'possible bug' message", async ({ expect }) => {
			await logPossibleBugMessage();
			expect(std.out).toMatchInlineSnapshot(
				`"[32mIf you think this is a bug then please create an issue at https://github.com/cloudflare/workers-sdk/issues/new/choose[0m"`
			);
		});

		it("should display a 'try updating' message if there is one available", async ({
			expect,
		}) => {
			(updateCheck as Mock).mockImplementation(async () => ({
				status: "update-available",
				latest: "123.123.123",
			}));
			await logPossibleBugMessage();
			expect(std.out).toMatchInlineSnapshot(`
			"[32mIf you think this is a bug then please create an issue at https://github.com/cloudflare/workers-sdk/issues/new/choose[0m
			Note that there is a newer version of Wrangler available (123.123.123). Consider checking whether upgrading resolves this error."
		`);
		});

		it("should display a warning if Bun is in use", async ({ expect }) => {
			const original = process.versions.bun;
			process.versions.bun = "v1";
			await logPossibleBugMessage();
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mWrangler does not support the Bun runtime. Please try this command again using Node.js via \`npm\` or \`pnpm\`. Alternatively, make sure you're not passing the \`--bun\` flag when running \`bun run wrangler ...\`[0m

				"
			`);
			process.versions.bun = original;
		});
	});
});
