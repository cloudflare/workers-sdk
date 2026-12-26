import assert from "node:assert";
import crypto from "node:crypto";
import { cp } from "node:fs/promises";
import { fetchResultBase } from "@cloudflare/workers-utils";
import { fetch } from "undici";
import { onTestFinished } from "vitest";
import { logger } from "../../src/logger";
import { E2E_ACCOUNT_WORKERS_DEV_DOMAIN } from "./account-id";
import {
	generateLeafCertificate,
	generateMtlsCertName,
	generateRootCertificate,
} from "./cert";
import { generateResourceName } from "./generate-resource-name";
import { makeRoot, removeFiles, seed } from "./setup";
import { waitForWorkersDev } from "./wait-for-workers-dev";
import {
	MINIFLARE_IMPORT,
	runWrangler,
	WRANGLER_IMPORT,
	WranglerLongLivedCommand,
} from "./wrangler";
import type { WranglerCommandOptions } from "./wrangler";
import type { Awaitable } from "miniflare";

export function importWrangler(): Promise<typeof import("../../src/cli")> {
	return import(WRANGLER_IMPORT.href);
}

export function importMiniflare(): Promise<typeof import("miniflare")> {
	return import(MINIFLARE_IMPORT.href);
}

/**
 * Use this class in your e2e tests to create a temp directory, seed it with files
 * and then run various Wrangler commands.
 */
export class WranglerE2ETestHelper {
	constructor(
		/** Provide an alternative to `onTestFinished` to handle tearing down resources. */
		public readonly onTeardown: (
			fn: () => Awaitable<void>,
			timeoutMs?: number
		) => void = onTestFinished
	) {}

	/** A temporary directory where files will be seeded and commands will be run. */
	tmpPath = makeRoot();

	/** Write files into the `tmpPath` directory. */
	async seed(files: Record<string, string | Uint8Array>): Promise<void>;
	async seed(sourceDir: string): Promise<void>;
	async seed(
		filesOrSourceDir: Record<string, string | Uint8Array> | string
	): Promise<void> {
		if (typeof filesOrSourceDir === "string") {
			await cp(filesOrSourceDir, this.tmpPath, { recursive: true });
		} else {
			await seed(this.tmpPath, filesOrSourceDir);
		}
	}

	/** Remove files from the `tmpPath` directory. */
	async removeFiles(files: string[]) {
		await removeFiles(this.tmpPath, files);
	}

	/** Run a Wrangler command that will not immediately exit, such as `wrangler dev`. */
	runLongLived(
		wranglerCommand: string,
		{
			cwd = this.tmpPath,
			stopOnTestFinished = true,
			...options
		}: WranglerCommandOptions & { stopOnTestFinished?: boolean } = {}
	): WranglerLongLivedCommand {
		const wrangler = new WranglerLongLivedCommand(wranglerCommand, {
			cwd,
			...options,
		});
		if (stopOnTestFinished) {
			onTestFinished(async () => {
				await wrangler.stop();
			});
		}
		return wrangler;
	}

	/** Run a Wrangler command that will execute and exit, such as `wrangler whoami` */
	async run(
		wranglerCommand: string,
		{ cwd = this.tmpPath, ...options }: WranglerCommandOptions = {}
	) {
		return runWrangler(wranglerCommand, { cwd, ...options });
	}

	/** Run a Wrangler command whose stdout should only be checked after it succeeds. */
	async runChecked(
		wranglerCommand: string,
		options: WranglerCommandOptions = {}
	) {
		const result = await this.run(wranglerCommand, options);
		assert(
			result.status === 0,
			`${wranglerCommand} exited with status ${result.status}\n${result.output}`
		);
		return result;
	}

	/**
	 * Run a Wrangler command as best-effort cleanup.
	 *
	 * Uses a short timeout (default 5s), captures output without logging it, and
	 * swallows errors so cleanup cannot obscure the original test failure.
	 */
	async bestEffortRun(
		wranglerCommand: string,
		{ timeout = 5_000, ...options }: WranglerCommandOptions = {}
	) {
		try {
			return await this.run(wranglerCommand, {
				timeout,
				...options,
				silent: true,
			});
		} catch {
			return undefined;
		}
	}

	/** Create a KV namespace and clean it up during tear-down. */
	async kv(isLocal: boolean) {
		const name = generateResourceName("kv" + Date.now()).replaceAll("-", "_");
		if (isLocal) {
			return name;
		}
		const result = await this.run(`wrangler kv namespace create ${name}`);
		const tomlMatch = /id = "([0-9a-f]{32})"/.exec(result.stdout);
		const jsonMatch = /"id": "([0-9a-f]{32})"/.exec(result.stdout);
		const match = jsonMatch ?? tomlMatch;
		assert(match !== null, `Cannot find ID in ${JSON.stringify(result)}`);
		const id = match[1];
		this.onTeardown(async () => {
			await this.run(`wrangler kv namespace delete --namespace-id ${id}`);
		});
		return id;
	}

	/** Create a WfP dispatch namespace and clean it up during tear-down. */
	async dispatchNamespace(isLocal: boolean) {
		const name = generateResourceName("dispatch");
		if (isLocal) {
			throw new Error(
				"Dispatch namespaces are not supported in local mode (yet)"
			);
		}
		await this.run(`wrangler dispatch-namespace create ${name}`);
		this.onTeardown(async () => {
			await this.run(`wrangler dispatch-namespace delete ${name}`);
		});
		return name;
	}

	/**
	 * Create an R2 bucket and then clean it up during tear-down.
	 *
	 * Be aware that it is not possible to delete an R2 bucket that still contains objects.
	 * So the caller will be responsible for removing all objects at the end of the test.
	 */
	async r2(isLocal: boolean) {
		const name = generateResourceName("r2");
		if (isLocal) {
			return name;
		}
		await this.run(`wrangler r2 bucket create ${name}`);
		this.onTeardown(async () => {
			await this.run(`wrangler r2 bucket delete ${name}`);
		});
		return name;
	}

	/** Create a D1 database and clean it up during tear-down. */
	async d1(isLocal: boolean) {
		const name = generateResourceName("d1");
		if (isLocal) {
			return { id: crypto.randomUUID(), name };
		}
		const result = await this.run(`wrangler d1 create ${name}`);
		const tomlMatch = /database_id = "([0-9a-f-]{36})"/.exec(result.stdout);
		const jsonMatch = /"database_id": "([0-9a-f-]{36})"/.exec(result.stdout);
		const match = jsonMatch ?? tomlMatch;
		assert(match !== null, `Cannot find ID in ${JSON.stringify(result)}`);
		const id = match[1];
		this.onTeardown(async () => {
			await this.run(`wrangler d1 delete -y ${name}`);
		}, 15_000);

		return { id, name };
	}

	/** Create a Vectorize index and clean it up during tear-down. */
	async vectorize(dimensions: number, metric: string, resourceName?: string) {
		// vectorize does not have a local dev mode yet, so we don't yet support the isLocal flag here
		const name = resourceName ?? generateResourceName("vectorize");
		if (!resourceName) {
			await this.run(
				`wrangler vectorize create ${name} --dimensions ${dimensions} --metric ${metric}`
			);
		}
		this.onTeardown(async () => {
			if (!resourceName) {
				await this.run(`wrangler vectorize delete ${name}`);
			}
		});

		return name;
	}

	/** Create a Hyperdrive connection and clean it up during tear-down. */
	async hyperdrive(
		isLocal: boolean,
		scheme: "postgresql" | "mysql" = "postgresql"
	): Promise<{ id: string; name: string }> {
		const name = generateResourceName("hyperdrive");

		if (isLocal) {
			return { id: crypto.randomUUID(), name };
		}

		const envVar =
			scheme === "mysql"
				? "HYPERDRIVE_MYSQL_DATABASE_URL"
				: "HYPERDRIVE_DATABASE_URL";
		const connectionString = process.env[envVar];

		assert(
			connectionString,
			`${envVar} must be set in order to create a Hyperdrive resource for this test`
		);

		const result = await this.run(
			`wrangler hyperdrive create ${name} --connection-string="${connectionString}"`
		);
		const tomlMatch = /id = "([0-9a-f]{32})"/.exec(result.stdout);
		const jsonMatch = /"id": "([0-9a-f]{32})"/.exec(result.stdout);
		const match = jsonMatch ?? tomlMatch;
		assert(match !== null, `Cannot find ID in ${JSON.stringify(result)}`);
		const id = match[1];
		this.onTeardown(async () => {
			await this.run(`wrangler hyperdrive delete ${id}`);
		});

		return { id, name };
	}

	/** Create a mTLS certificate and clean it up during tear-down. */
	async cert() {
		// Generate root and leaf certificates
		const { certificate: rootCert, privateKey: rootKey } =
			generateRootCertificate();
		const { certificate: leafCert, privateKey: leafKey } =
			generateLeafCertificate(rootCert, rootKey);

		// locally generated certs/key
		await this.seed({ "mtls_client_cert_file.pem": leafCert });
		await this.seed({ "mtls_client_private_key_file.pem": leafKey });

		const name = generateMtlsCertName();
		const output = await this.run(
			`wrangler cert upload mtls-certificate --name ${name} --cert "mtls_client_cert_file.pem" --key "mtls_client_private_key_file.pem"`
		);
		const match = output.stdout.match(/ID:\s+(?<certId>.*)$/m);
		const certificateId = match?.groups?.certId;
		assert(certificateId, `Cannot find ID in ${JSON.stringify(output)}`);
		this.onTeardown(async () => {
			await this.bestEffortRun(`wrangler cert delete --name ${name}`);
		});
		return certificateId;
	}

	/**
	 * Ensure a worker with a well-known `preserve-e2e-*` name is deployed.
	 *
	 * Checks whether the worker is already live by fetching its workers.dev
	 * URL (controlled by `E2E_ACCOUNT_WORKERS_DEV_DOMAIN`). If it responds
	 * with a non-404 status the deploy is skipped; otherwise `wrangler deploy`
	 * is run and the helper waits for the worker to become available.
	 *
	 * No cleanup is registered — the worker is expected to persist across
	 * test runs and is excluded from the periodic e2e cleanup job by its
	 * `preserve-e2e-` prefix.
	 */
	async ensureWorkerDeployed({
		workerName,
		entryPoint = "",
		configPath,
	}: {
		workerName: string;
		entryPoint?: string;
		configPath?: string;
	}): Promise<void> {
		const deployedUrl = `https://${workerName}.${E2E_ACCOUNT_WORKERS_DEV_DOMAIN}/`;
		try {
			const response = await fetch(deployedUrl);
			if (response.status !== 404) {
				return; // Worker already exists
			}
		} catch {
			// Worker doesn't exist or is not reachable — fall through to deploy
		}
		const configOption = configPath ? `-c ${configPath}` : "";
		await this.run(
			`wrangler deploy ${entryPoint} --name ${workerName} ${configOption} --compatibility-date 2025-01-01`
		);
		const response = await waitForWorkersDev(deployedUrl);
		assert(
			response.status === 200,
			`Expected status 200 but got ${response.status}`
		);
	}

	/**
	 * Create a worker for the test and attempt to delete it after the test has finished.
	 *
	 * If this is called inside a beforeXxx hook the helper cannot call onTestFinished,
	 * in which case it is the caller's responsibility to set `cleanOnTestFinished` to false
	 * and then call `cleanup` returned from this helper.
	 */
	async worker(options: {
		workerName: string;
		entryPoint?: string;
		configPath?: string;
		extraFlags?: string[];
		cleanOnTestFinished: false;
	}): Promise<{
		deployedUrl: string;
		stdout: string;
		cleanup: () => Promise<void>;
	}>;
	async worker(options: {
		workerName: string;
		entryPoint?: string;
		configPath?: string;
		extraFlags?: string[];
		cleanOnTestFinished?: boolean;
	}): Promise<{
		deployedUrl: string;
		stdout: string;
	}>;
	async worker({
		workerName,
		entryPoint = "",
		configPath,
		extraFlags = [],
		cleanOnTestFinished = true,
	}: {
		workerName: string;
		entryPoint?: string;
		configPath?: string;
		extraFlags?: string[];
		cleanOnTestFinished?: boolean;
	}) {
		const configOption = configPath ? `-c ${configPath}` : "";
		const workerNameOption = `--name ${workerName}`;
		const { stdout } = await this.run(
			`wrangler deploy ${entryPoint} ${workerNameOption} ${configOption} --compatibility-date 2025-01-01 ${extraFlags.join(" ")}`
		);

		const urlMatcher = new RegExp(
			`(?<url>https:\\/\\/${workerName}\\..+?\\.workers\\.dev)`
		);

		const deployedUrl = stdout.match(urlMatcher)?.groups?.url;
		assert(deployedUrl, `Cannot find URL in ${JSON.stringify(stdout)}`);

		const cleanup = async () => {
			await this.bestEffortRun(`wrangler delete --name ${workerName} --force`);
		};

		if (cleanOnTestFinished) {
			try {
				this.onTeardown(cleanup, 15_000);
			} catch (e) {
				await cleanup();
				throw new Error(
					"Failed to register cleanup for worker.\nPerhaps you called this outside an `it` block?\nIf so, pass `cleanOnTestFinished: false` and then use the returned `cleanup` helper yourself",
					{ cause: e }
				);
			}
		}

		try {
			const response = await waitForWorkersDev(deployedUrl);
			assert(
				response.status === 200,
				`Expected status 200 but got ${response.status}`
			);
		} catch (error) {
			if (!cleanOnTestFinished) {
				await cleanup();
			}
			throw error;
		}

		return cleanOnTestFinished
			? { deployedUrl, stdout }
			: { deployedUrl, stdout, cleanup };
	}

	/** Create an AI Search instance (backed by an R2 bucket) in the default namespace and clean both up during tear-down. */
	async aiSearchInstance(): Promise<{
		instanceId: string;
		bucketName: string;
	}> {
		const instanceId = generateResourceName("ai-search");
		const bucketName = generateResourceName("ai-search-r2");
		const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
		assert(accountId, "CLOUDFLARE_ACCOUNT_ID environment variable is required");
		const apiToken = process.env.CLOUDFLARE_API_TOKEN;
		assert(apiToken, "CLOUDFLARE_API_TOKEN environment variable is required");

		// Create the R2 bucket first — must be torn down after the instance
		await this.run(`wrangler r2 bucket create ${bucketName}`);
		this.onTeardown(async () => {
			await this.run(`wrangler r2 bucket delete ${bucketName}`);
		});

		// Create the AI Search instance backed by the R2 bucket
		const resp = await fetch(
			`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai-search/namespaces/default/instances`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${apiToken}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					id: instanceId,
					type: "r2",
					source: bucketName,
				}),
			}
		);
		assert(
			resp.ok,
			`Failed to create AI Search instance: ${await resp.text()}`
		);

		this.onTeardown(async () => {
			try {
				await fetch(
					`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai-search/namespaces/default/instances/${instanceId}`,
					{
						method: "DELETE",
						headers: { Authorization: `Bearer ${apiToken}` },
					}
				);
			} catch (e) {
				console.warn(`Failed to delete AI Search instance ${instanceId}:`, e);
			}
		});

		return { instanceId, bucketName };
	}

	/** Create a ZeroTrust tunnel and clean it up during tear-down. */
	async tunnel(): Promise<string> {
		const name = generateResourceName("tunnel");
		const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
		const apiToken = process.env.CLOUDFLARE_API_TOKEN;
		assert(accountId, "CLOUDFLARE_ACCOUNT_ID environment variable is required");
		assert(apiToken, "CLOUDFLARE_API_TOKEN environment variable is required");
		const resource = `/accounts/${accountId}/cfd_tunnel`;
		const tunnel = await fetchResultBase<{ id?: string }>(
			{},
			resource,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name, config_src: "cloudflare" }),
			},
			"wrangler-e2e",
			logger,
			undefined,
			undefined,
			{ apiToken }
		);

		if (!tunnel.id) {
			throw new Error("Failed to create tunnel: tunnel ID is undefined");
		}

		const tunnelId = tunnel.id;

		this.onTeardown(async () => {
			try {
				await fetchResultBase(
					{},
					`${resource}/${encodeURIComponent(tunnelId)}`,
					{ method: "DELETE" },
					"wrangler-e2e",
					logger,
					undefined,
					undefined,
					{ apiToken }
				);
			} catch (error) {
				// Ignore deletion errors in cleanup
				console.warn(`Failed to delete tunnel ${tunnelId}:`, error);
			}
		});

		return tunnelId;
	}
}
