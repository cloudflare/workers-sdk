import { spinner } from "@cloudflare/cli-shared-helpers/interactive";
import { getCloudflareAPITokenFromEnv } from "@cloudflare/workers-auth";
import {
	APIError,
	parseJSON,
	UserError,
	truncate,
} from "@cloudflare/workers-utils";
import { fetch } from "@cloudflare/workers-utils/http-transport";
import prettyBytes from "pretty-bytes";
import {
	createAlias,
	createCommand,
	createNamespace,
} from "../core/create-command";
import { logger } from "../logger";
import { getWranglerBasinSqlAuthToken } from "../user/auth-variables";

interface SqlQueryResponse {
	result?: {
		request_id?: string;
		schema: { name: string; type: string }[];
		rows: Record<string, unknown>[];
		metrics: {
			r2_requests_count: number;
			files_scanned: number;
			bytes_scanned: number;
		};
	};
	success: boolean;
	errors: { code: number; message: string }[];
	messages: string[];
}

function formatSqlResults(data: SqlQueryResponse, duration: number): void {
	if (!data?.result?.rows || data.result.rows.length === 0) {
		logger.log("Query executed successfully with no results");
		return;
	}

	const { schema, rows, metrics } = data.result;
	const column_order = schema.map((field) => field.name);
	logger.table(
		rows.map((row) =>
			Object.fromEntries(
				column_order.map((column) => {
					const value = row[column];
					if (value === null || value === undefined) {
						return [column, ""];
					}
					if (typeof value === "object") {
						return [
							column,
							JSON.stringify(value, (_k, v) => (v === null ? "" : v)),
						];
					}
					return [column, String(value)];
				})
			)
		),
		{ wordWrap: true, head: column_order }
	);

	logger.log(
		`Read ${prettyBytes(metrics.bytes_scanned)} across ${metrics.files_scanned} files from R2`
	);
	if (duration > 0) {
		const bytesPerSecond = (metrics.bytes_scanned / duration) * 1000;
		logger.log(`On average, ${prettyBytes(bytesPerSecond)} / s`);
	}
}

export const basinSqlNamespace = createNamespace({
	metadata: {
		description: "Send queries and manage Basin SQL",
		status: "stable",
		owner: "Product: Basin SQL",
	},
});

export const r2SqlAlias = createAlias({
	aliasOf: "wrangler basin sql",
	metadata: {
		hidden: true,
	},
});

const DEFAULT_API_HOST = "api.sql.cloudflarestorage.com";

const JURISDICTION_API_HOSTS = {
	fedramp: "api.fedramp.sql.cloudflarestorage.com",
};

type Jurisdiction = keyof typeof JURISDICTION_API_HOSTS;

export const basinSqlQueryCommand = createCommand({
	metadata: {
		description: "Execute SQL query against Basin Catalog",
		status: "stable",
		owner: "Product: Basin SQL",
	},
	positionalArgs: ["warehouse", "query"],
	args: {
		warehouse: {
			describe: "Basin Catalog warehouse name",
			type: "string",
			demandOption: true,
		},
		query: {
			describe: "The SQL query to execute",
			type: "string",
			demandOption: true,
		},
		jurisdiction: {
			describe: "The jurisdiction of the warehouse's R2 bucket",
			alias: "J",
			requiresArg: true,
			choices: Object.keys(JURISDICTION_API_HOSTS) as Jurisdiction[],
		},
	},
	async handler({ warehouse, query, jurisdiction }) {
		let token = getWranglerBasinSqlAuthToken();
		if (!token) {
			token = getCloudflareAPITokenFromEnv();
			if (!token) {
				throw new UserError(
					"Missing WRANGLER_BASIN_SQL_AUTH_TOKEN environment variable. " +
						"Tried to fallback to CLOUDFLARE_API_TOKEN, didn't find it either. " +
						"Please follow instructions in https://developers.cloudflare.com/r2/sql/platform/troubleshooting/ to create a token. " +
						"Once done, you can prefix the command with the variable definition like so: `WRANGLER_BASIN_SQL_AUTH_TOKEN=... wrangler basin sql query ...`. " +
						"There also other ways to provide the value of this variable, see https://developers.cloudflare.com/workers/wrangler/system-environment-variables/ for more details.",
					{ telemetryMessage: "basin sql query missing auth token" }
				);
			} else {
				logger.warn(
					"Missing WRANGLER_BASIN_SQL_AUTH_TOKEN environment variable, falling back to CLOUDFLARE_API_TOKEN"
				);
			}
		}

		const splitIndex = warehouse.indexOf("_");
		if (splitIndex === -1) {
			throw new UserError(
				`Invalid warehouse name format '${warehouse}'. Expected the format '<account-id>_<bucket-name>' (e.g. 'abc123_my-bucket'). You can find the warehouse name by running: wrangler basin catalog get <bucket>`,
				{
					telemetryMessage: "basin sql query invalid warehouse format",
				}
			);
		}
		const [accountId, bucketName] = [
			warehouse.slice(0, splitIndex),
			warehouse.slice(splitIndex + 1),
		];

		const s = spinner();
		s.start("Query in progress");
		const apiHost =
			jurisdiction === undefined
				? DEFAULT_API_HOST
				: JURISDICTION_API_HOSTS[jurisdiction];
		const apiUrl = `https://${apiHost}/api/v1/accounts/${accountId}/basin-sql/query/${bucketName}`;
		let responseStatus = null;
		let statusText = null;
		let text = null;
		let duration = null;
		try {
			const start = Date.now();
			const response = await fetch(apiUrl, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					warehouse,
					query,
				}),
			});
			responseStatus = response.status;
			statusText = response.statusText;
			text = await response.text();
			duration = Date.now() - start;
		} catch (error) {
			throw new APIError({
				text: `Failed to connect to Basin SQL API: ${error instanceof Error ? error.message : String(error)}`,
				telemetryMessage: false,
			});
		}

		if (responseStatus === 403) {
			logger.error(
				"Please check that token in WRANGLER_BASIN_SQL_AUTH_TOKEN or CLOUDFLARE_API_TOKEN has the correct permissions. " +
					"See https://developers.cloudflare.com/r2/sql/platform/troubleshooting/ for more details."
			);
		}

		let parsed = null;
		try {
			parsed = parseJSON(text) as SqlQueryResponse;
		} catch {
			throw new APIError({
				text: "Received a malformed response from the API",
				notes: [
					{
						text: truncate(text, 100),
					},
					{
						text: `POST ${apiUrl} -> ${responseStatus} ${statusText}`,
					},
				],
				status: responseStatus,
				telemetryMessage: false,
			});
		}

		s.stop();
		if (parsed.success) {
			formatSqlResults(parsed, duration);
		} else {
			let errors = "";
			for (const { code, message } of parsed.errors) {
				errors += `\n* ${code}: ${message}`;
			}
			throw new UserError(
				`Query failed because of the following errors:${errors}`,
				{ telemetryMessage: "basin sql query failed" }
			);
		}
	},
});
