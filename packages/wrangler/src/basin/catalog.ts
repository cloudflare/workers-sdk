import { APIError, UserError } from "@cloudflare/workers-utils";
import {
	createAlias,
	createCommand,
	createNamespace,
} from "../core/create-command";
import { confirm } from "../dialogs";
import { logger } from "../logger";
import {
	disableR2Catalog,
	disableR2CatalogCompaction,
	disableR2CatalogSnapshotExpiration,
	disableR2CatalogTableCompaction,
	disableR2CatalogTableSnapshotExpiration,
	enableR2Catalog,
	enableR2CatalogCompaction,
	enableR2CatalogSnapshotExpiration,
	enableR2CatalogTableCompaction,
	enableR2CatalogTableSnapshotExpiration,
	getR2Catalog,
	resolveCatalogUri,
	upsertR2CatalogCredential,
} from "../r2/helpers/catalog";
import { requireAuth } from "../user";
import formatLabelledValues from "../utils/render-labelled-values";

/**
 * Validates that namespace and table positional args are either both provided or both omitted.
 * Throws a {@link UserError} if only one of the two is given.
 *
 * @param namespace The namespace argument value
 * @param table The table argument value
 * @param bucket The bucket name (used in the retry hint)
 * @param subcommand The subcommand path after "wrangler basin catalog" (e.g. "compaction enable")
 */
function validateNamespaceAndTable(
	namespace: string | undefined,
	table: string | undefined,
	bucket: string,
	subcommand: string
): void {
	const telemetryBase = `basin catalog ${subcommand.replace("-", " ")}`;
	if (namespace && !table) {
		throw new UserError(
			`Both namespace and table must be provided together. You specified namespace without table. Retry by running:\n  wrangler basin catalog ${subcommand} ${bucket} <namespace> <table>`,
			{
				telemetryMessage: `${telemetryBase} missing table`,
			}
		);
	}
	if (!namespace && table) {
		throw new UserError(
			`Both namespace and table must be provided together. You specified table without namespace. Retry by running:\n  wrangler basin catalog ${subcommand} ${bucket} <namespace> <table>`,
			{
				telemetryMessage: `${telemetryBase} missing namespace`,
			}
		);
	}
}

export const basinCatalogNamespace = createNamespace({
	metadata: {
		description:
			"Manage Basin Catalog for your R2 buckets - provides an Iceberg REST interface for query engines like Spark and PyIceberg",
		status: "stable",
		owner: "Product: Basin Catalog",
	},
});

export const r2BucketCatalogAlias = createAlias({
	aliasOf: "wrangler basin catalog",
	metadata: {
		hidden: true,
	},
});

export const basinCatalogEnableCommand = createCommand({
	metadata: {
		description: "Enable Basin Catalog on an R2 bucket",
		status: "stable",
		owner: "Product: Basin Catalog",
	},
	positionalArgs: ["bucket"],
	args: {
		bucket: {
			describe: "The name of the bucket to enable",
			type: "string",
			demandOption: true,
		},
		jurisdiction: {
			describe:
				"The jurisdiction of the bucket, such as 'fedramp'. Set on first enable and cannot change. Requires the token argument.",
			alias: "J",
			requiresArg: true,
			type: "string",
			implies: "token",
		},
		token: {
			describe:
				"A Cloudflare API token with access to the bucket, stored for catalog maintenance jobs. Required when setting the jurisdiction argument.",
			requiresArg: true,
			type: "string",
		},
	},
	async handler(args, { config }) {
		const accountId = await requireAuth(config);
		const response = await enableR2Catalog(config, accountId, args.bucket, {
			jurisdiction: args.jurisdiction,
			token: args.token,
		});

		const catalogHost = resolveCatalogUri(response.catalog_uri, response.name);

		logger.log(
			`✨ Successfully enabled Basin Catalog on bucket '${args.bucket}'.

Catalog URI: '${catalogHost}'
Warehouse: '${response.name}'

Use this Catalog URI with Iceberg-compatible query engines (Spark, PyIceberg etc.) to query data as tables.
Note: You will need a Cloudflare API token with 'Basin Catalog' permission to authenticate your client with this catalog.
For more details, refer to: https://developers.cloudflare.com/r2/api/s3/tokens/`
		);
	},
});

export const basinCatalogDisableCommand = createCommand({
	metadata: {
		description: "Disable Basin Catalog for an R2 bucket",
		status: "stable",
		owner: "Product: Basin Catalog",
	},
	positionalArgs: ["bucket"],
	args: {
		bucket: {
			describe: "The name of the bucket to disable Basin Catalog for",
			type: "string",
			demandOption: true,
		},
	},
	async handler(args, { config }) {
		const accountId = await requireAuth(config);

		const confirmedDisable = await confirm(
			`Are you sure you want to disable Basin Catalog for bucket '${args.bucket}'?`
		);
		if (!confirmedDisable) {
			logger.log("Disable cancelled.");
			return;
		}

		try {
			await disableR2Catalog(config, accountId, args.bucket);

			logger.log(
				`Successfully disabled Basin Catalog on bucket '${args.bucket}'.`
			);
		} catch (e) {
			// Basin Catalog 40401 corresponds to a 404
			if (e instanceof APIError && e.code == 40401) {
				logger.log(
					`Basin Catalog is not enabled for bucket '${args.bucket}'. Please use 'wrangler basin catalog enable ${args.bucket}' to first enable Basin Catalog on this bucket.`
				);
			} else {
				throw e;
			}
		}
	},
});

export const basinCatalogGetCommand = createCommand({
	metadata: {
		description: "Get the status of Basin Catalog for an R2 bucket",
		status: "stable",
		owner: "Product: Basin Catalog",
	},
	positionalArgs: ["bucket"],
	args: {
		bucket: {
			describe:
				"The name of the R2 bucket whose Basin Catalog status to retrieve",
			type: "string",
			demandOption: true,
		},
	},
	async handler(args, { config }) {
		const accountId = await requireAuth(config);

		logger.log(`Getting Basin Catalog status for '${args.bucket}'...\n`);

		try {
			const catalog = await getR2Catalog(config, accountId, args.bucket);

			const output = {
				"Catalog URI": resolveCatalogUri(catalog.catalog_uri, catalog.name),
				Warehouse: catalog.name,
				...(catalog.jurisdiction && { Jurisdiction: catalog.jurisdiction }),
				Status: catalog.status,
			};

			logger.log(formatLabelledValues(output));
		} catch (e) {
			// Basin Catalog 40401 corresponds to a 404
			if (e instanceof APIError && e.code == 40401) {
				logger.log(
					`Basin Catalog is not enabled for bucket '${args.bucket}'. Please use 'wrangler basin catalog enable ${args.bucket}' to first enable Basin Catalog on this bucket.`
				);
			} else {
				throw e;
			}
		}
	},
});

export const basinCatalogCompactionNamespace = createNamespace({
	metadata: {
		description:
			"Control settings for automatic file compaction maintenance jobs for Basin Catalog",
		status: "stable",
		owner: "Product: Basin Catalog",
	},
});

export const basinCatalogCompactionEnableCommand = createCommand({
	metadata: {
		description:
			"Enable automatic file compaction for Basin Catalog or a specific table",
		status: "stable",
		owner: "Product: Basin Catalog",
	},
	positionalArgs: ["bucket", "namespace", "table"],
	args: {
		bucket: {
			describe: "The name of the bucket which contains the catalog",
			type: "string",
			demandOption: true,
		},
		namespace: {
			describe:
				"The namespace containing the table (optional, for table-level compaction)",
			type: "string",
			demandOption: false,
		},
		table: {
			describe: "The name of the table (optional, for table-level compaction)",
			type: "string",
			demandOption: false,
		},
		"target-size": {
			describe:
				"The target size for compacted files in MB (allowed values: 64, 128, 256, 512)",
			type: "number",
			demandOption: false,
			default: 128,
		},
		token: {
			describe:
				"A cloudflare api token with access to R2 and Basin Catalog (required for catalog-level compaction settings only)",
			demandOption: false,
			type: "string",
		},
	},
	async handler(args, { config }) {
		const accountId = await requireAuth(config);

		validateNamespaceAndTable(
			args.namespace,
			args.table,
			args.bucket,
			"compaction enable"
		);

		if (args.namespace && args.table) {
			// Table-level compaction
			await enableR2CatalogTableCompaction(
				config,
				accountId,
				args.bucket,
				args.namespace,
				args.table,
				args.targetSize !== 128 ? args.targetSize : undefined
			);

			logger.log(
				`✨ Successfully enabled file compaction for table '${args.namespace}.${args.table}' in bucket '${args.bucket}'.`
			);
		} else {
			// Catalog-level compaction - token is required
			if (!args.token) {
				throw new UserError(
					"Token is required for catalog-level compaction. Use --token flag to provide a Cloudflare API token.",
					{
						telemetryMessage: "basin catalog compaction enable missing token",
					}
				);
			}

			await upsertR2CatalogCredential(
				config,
				accountId,
				args.bucket,
				args.token
			);

			await enableR2CatalogCompaction(
				config,
				accountId,
				args.bucket,
				args.targetSize
			);

			logger.log(
				`✨ Successfully enabled file compaction for Basin Catalog on bucket '${args.bucket}'.

Compaction will automatically combine small files into larger ones to improve query performance.
For more details, refer to: https://developers.cloudflare.com/r2/data-catalog/about-compaction/`
			);
		}
	},
});

export const basinCatalogCompactionDisableCommand = createCommand({
	metadata: {
		description:
			"Disable automatic file compaction for Basin Catalog or a specific table",
		status: "stable",
		owner: "Product: Basin Catalog",
	},
	positionalArgs: ["bucket", "namespace", "table"],
	args: {
		bucket: {
			describe: "The name of the bucket which contains the catalog",
			type: "string",
			demandOption: true,
		},
		namespace: {
			describe:
				"The namespace containing the table (optional, for table-level compaction)",
			type: "string",
			demandOption: false,
		},
		table: {
			describe: "The name of the table (optional, for table-level compaction)",
			type: "string",
			demandOption: false,
		},
	},
	async handler(args, { config }) {
		const accountId = await requireAuth(config);

		validateNamespaceAndTable(
			args.namespace,
			args.table,
			args.bucket,
			"compaction disable"
		);

		if (args.namespace && args.table) {
			// Table-level compaction
			const confirmedDisable = await confirm(
				`Are you sure you want to disable file compaction for table '${args.namespace}.${args.table}' in bucket '${args.bucket}'?`
			);
			if (!confirmedDisable) {
				logger.log("Disable cancelled.");
				return;
			}

			await disableR2CatalogTableCompaction(
				config,
				accountId,
				args.bucket,
				args.namespace,
				args.table
			);

			logger.log(
				`Successfully disabled file compaction for table '${args.namespace}.${args.table}' in bucket '${args.bucket}'.`
			);
		} else {
			// Catalog-level compaction
			const confirmedDisable = await confirm(
				`Are you sure you want to disable file compaction for Basin Catalog on bucket '${args.bucket}'?`
			);
			if (!confirmedDisable) {
				logger.log("Disable cancelled.");
				return;
			}

			await disableR2CatalogCompaction(config, accountId, args.bucket);

			logger.log(
				`Successfully disabled file compaction for Basin Catalog on bucket '${args.bucket}'.`
			);
		}
	},
});

export const basinCatalogSnapshotExpirationNamespace = createNamespace({
	metadata: {
		description:
			"Control settings for automatic snapshot expiration maintenance jobs for Basin Catalog",
		status: "stable",
		owner: "Product: Basin Catalog",
	},
});

export const basinCatalogSnapshotExpirationEnableCommand = createCommand({
	metadata: {
		description:
			"Enable automatic snapshot expiration for Basin Catalog or a specific table",
		status: "stable",
		owner: "Product: Basin Catalog",
	},
	positionalArgs: ["bucket", "namespace", "table"],
	args: {
		bucket: {
			describe: "The name of the bucket which contains the catalog",
			type: "string",
			demandOption: true,
		},
		namespace: {
			describe:
				"The namespace containing the table (optional, for table-level snapshot expiration)",
			type: "string",
			demandOption: false,
		},
		table: {
			describe:
				"The name of the table (optional, for table-level snapshot expiration)",
			type: "string",
			demandOption: false,
		},
		"older-than-days": {
			describe: "Delete snapshots older than this many days, defaults to 30",
			type: "number",
			demandOption: false,
		},
		"retain-last": {
			describe: "The minimum number of snapshots to retain, defaults to 5",
			type: "number",
			demandOption: false,
		},
		token: {
			describe:
				"A cloudflare api token with access to R2 and Basin Catalog (required for catalog-level snapshot expiration settings only)",
			demandOption: false,
			type: "string",
		},
	},
	async handler(args, { config }) {
		const accountId = await requireAuth(config);

		validateNamespaceAndTable(
			args.namespace,
			args.table,
			args.bucket,
			"snapshot-expiration enable"
		);

		if (args.namespace && args.table) {
			// Table-level snapshot expiration
			await enableR2CatalogTableSnapshotExpiration(
				config,
				accountId,
				args.bucket,
				args.namespace,
				args.table,
				args.olderThanDays,
				args.retainLast
			);

			logger.log(
				`✨ Successfully enabled snapshot expiration for table '${args.namespace}.${args.table}' in bucket '${args.bucket}'.`
			);
		} else {
			// Catalog-level snapshot expiration - token is required
			if (!args.token) {
				throw new UserError(
					"Token is required for catalog-level snapshot expiration. Use --token flag to provide a Cloudflare API token.",
					{
						telemetryMessage:
							"basin catalog snapshot expiration enable missing token",
					}
				);
			}

			await upsertR2CatalogCredential(
				config,
				accountId,
				args.bucket,
				args.token
			);

			await enableR2CatalogSnapshotExpiration(
				config,
				accountId,
				args.bucket,
				args.olderThanDays,
				args.retainLast
			);

			logger.log(
				`✨ Successfully enabled snapshot expiration for Basin Catalog on bucket '${args.bucket}'.

Snapshot expiration will automatically delete old table snapshots to save storage costs.
For more details, refer to: https://developers.cloudflare.com/r2/data-catalog/`
			);
		}
	},
});

export const basinCatalogSnapshotExpirationDisableCommand = createCommand({
	metadata: {
		description:
			"Disable automatic snapshot expiration for Basin Catalog or a specific table",
		status: "stable",
		owner: "Product: Basin Catalog",
	},
	positionalArgs: ["bucket", "namespace", "table"],
	args: {
		bucket: {
			describe: "The name of the bucket which contains the catalog",
			type: "string",
			demandOption: true,
		},
		namespace: {
			describe:
				"The namespace containing the table (optional, for table-level snapshot expiration)",
			type: "string",
			demandOption: false,
		},
		table: {
			describe:
				"The name of the table (optional, for table-level snapshot expiration)",
			type: "string",
			demandOption: false,
		},
		force: {
			describe: "Skip confirmation prompt",
			type: "boolean",
			default: false,
		},
	},
	async handler(args, { config }) {
		const accountId = await requireAuth(config);

		validateNamespaceAndTable(
			args.namespace,
			args.table,
			args.bucket,
			"snapshot-expiration disable"
		);

		if (args.namespace && args.table) {
			// Table-level snapshot expiration
			if (!args.force) {
				const confirmedDisable = await confirm(
					`Are you sure you want to disable snapshot expiration for table '${args.namespace}.${args.table}' in bucket '${args.bucket}'?`
				);
				if (!confirmedDisable) {
					logger.log("Disable cancelled.");
					return;
				}
			}

			await disableR2CatalogTableSnapshotExpiration(
				config,
				accountId,
				args.bucket,
				args.namespace,
				args.table
			);

			logger.log(
				`Successfully disabled snapshot expiration for table '${args.namespace}.${args.table}' in bucket '${args.bucket}'.`
			);
		} else {
			// Catalog-level snapshot expiration
			if (!args.force) {
				const confirmedDisable = await confirm(
					`Are you sure you want to disable snapshot expiration for Basin Catalog on bucket '${args.bucket}'?`
				);
				if (!confirmedDisable) {
					logger.log("Disable cancelled.");
					return;
				}
			}

			await disableR2CatalogSnapshotExpiration(config, accountId, args.bucket);

			logger.log(
				`Successfully disabled snapshot expiration for Basin Catalog on bucket '${args.bucket}'.`
			);
		}
	},
});
