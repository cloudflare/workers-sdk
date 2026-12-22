import { CommandLineArgsError, UserError } from "@cloudflare/workers-utils";
import {
	bucketFormatMessage,
	isValidR2BucketName,
} from "@cloudflare/workers-utils/config";
import { createCommand } from "../../../core/create-command";
import { logger } from "../../../logger";
import { requireAuth } from "../../../user";
import { createSink } from "../../client";
import { applyDefaultsToSink, SINK_DEFAULTS } from "../../defaults";
import { authorizeR2Bucket, JURISDICTION_CHOICES } from "../../index";
import { validateEntityName } from "../../validate";
import { displaySinkConfiguration } from "./utils";
import type {
	CreateSinkRequest,
	JsonFormat,
	ParquetFormat,
	SinkFormat,
} from "../../types";

function isJsonCompression(
	compression: string | undefined
): compression is NonNullable<JsonFormat["compression"]> {
	return compression === "uncompressed" || compression === "gzip";
}

function isParquetCompression(
	compression: string | undefined
): compression is NonNullable<ParquetFormat["compression"]> {
	return (
		compression === "uncompressed" ||
		compression === "snappy" ||
		compression === "gzip" ||
		compression === "zstd" ||
		compression === "lz4"
	);
}

function parseSinkType(type: string): "r2" | "r2_data_catalog" {
	if (type === "r2" || type === "r2-data-catalog") {
		return type === "r2-data-catalog" ? "r2_data_catalog" : "r2";
	}
	throw new UserError(
		`Invalid sink type: ${type}. Must be 'r2' or 'r2-data-catalog'`,
		{ telemetryMessage: "pipelines sinks create invalid sink type" }
	);
}

export const pipelinesSinksCreateCommand = createCommand({
	metadata: {
		description: "Create a new sink",
		owner: "Product: Pipelines",
		status: "stable",
	},
	positionalArgs: ["sink"],
	args: {
		sink: {
			describe: "The name of the sink to create",
			type: "string",
			demandOption: true,
		},
		type: {
			describe: "The type of sink to create",
			type: "string",
			choices: ["r2", "r2-data-catalog"],
			demandOption: true,
		},
		bucket: {
			describe: "R2 bucket name",
			type: "string",
			demandOption: true,
		},
		jurisdiction: {
			describe: "The jurisdiction where the R2 bucket exists",
			alias: "J",
			type: "string",
			choices: JURISDICTION_CHOICES,
		},
		format: {
			describe: "Output format",
			type: "string",
			choices: ["json", "parquet"],
			default: SINK_DEFAULTS.format.type,
		},
		compression: {
			describe:
				"Compression method (JSON supports uncompressed and gzip; Parquet defaults to zstd)",
			type: "string",
			choices: ["uncompressed", "snappy", "gzip", "zstd", "lz4"],
		},
		"target-row-group-size": {
			describe: "Target row group size for parquet format",
			type: "string",
		},
		path: {
			describe: "The base prefix in your bucket where data will be written",
			type: "string",
		},
		partitioning: {
			describe: "Time partition pattern (r2 sinks only)",
			type: "string",
		},
		"roll-size": {
			describe: "Roll file size in MB",
			type: "number",
		},
		"roll-interval": {
			describe: "Roll file interval in seconds",
			type: "number",
			default: SINK_DEFAULTS.rolling_policy.interval_seconds,
		},
		"access-key-id": {
			describe:
				"R2 access key ID (leave empty for R2 credentials to be automatically created)",
			type: "string",
			implies: "secret-access-key",
		},
		"secret-access-key": {
			describe:
				"R2 secret access key (leave empty for R2 credentials to be automatically created)",
			type: "string",
			implies: "access-key-id",
		},
		namespace: {
			describe: "Basin Catalog namespace (required for r2-data-catalog)",
			type: "string",
		},
		table: {
			describe: "Table name within namespace (required for r2-data-catalog)",
			type: "string",
		},
		"catalog-token": {
			describe:
				"Authentication token for Basin Catalog (required for r2-data-catalog)",
			type: "string",
		},
	},
	validateArgs: (args) => {
		validateEntityName("sink", args.sink);

		const sinkType = parseSinkType(args.type);

		if (!isValidR2BucketName(args.bucket)) {
			throw new CommandLineArgsError(
				`The bucket name "${args.bucket}" is invalid. ${bucketFormatMessage}`,
				{ telemetryMessage: "pipelines sinks create invalid bucket name" }
			);
		}

		if (sinkType === "r2_data_catalog") {
			if (!args.namespace) {
				throw new CommandLineArgsError(
					"--namespace is required for r2-data-catalog sinks",
					{ telemetryMessage: "pipelines sinks create missing namespace" }
				);
			}
			if (!args.table) {
				throw new CommandLineArgsError(
					"--table is required for r2-data-catalog sinks",
					{ telemetryMessage: "pipelines sinks create missing table" }
				);
			}
			if (!args.catalogToken) {
				throw new CommandLineArgsError(
					"--catalog-token is required for r2-data-catalog sinks",
					{ telemetryMessage: "pipelines sinks create missing catalog token" }
				);
			}
			if (args.format === "json") {
				throw new CommandLineArgsError(
					"r2-data-catalog sinks only support parquet format, not JSON",
					{ telemetryMessage: "pipelines sinks create invalid format" }
				);
			}
			// Enforce minimum interval for Basin Catalog to prevent compaction issues
			if (
				args.rollInterval !== undefined &&
				args.rollInterval < SINK_DEFAULTS.rolling_policy.min_interval_seconds
			) {
				throw new CommandLineArgsError(
					`Pipeline frequency must be at least ${SINK_DEFAULTS.rolling_policy.min_interval_seconds} seconds for Basin Catalog sinks to prevent compaction issues. Current value: ${args.rollInterval} seconds.`,
					{
						telemetryMessage:
							"pipelines basin catalog interval below minimum threshold",
					}
				);
			}
		}

		if (args.format === "json") {
			if (args.compression && !isJsonCompression(args.compression)) {
				throw new CommandLineArgsError(
					"JSON sinks only support 'uncompressed' or 'gzip' compression",
					{
						telemetryMessage: "pipelines sinks create invalid json compression",
					}
				);
			}

			if (args.targetRowGroupSize) {
				throw new CommandLineArgsError(
					"--target-row-group-size is only supported for Parquet sinks",
					{
						telemetryMessage:
							"pipelines sinks create invalid json row group size",
					}
				);
			}
		}
	},
	async handler(args, { config }) {
		const accountId = await requireAuth(config);
		const sinkName = args.sink;
		const sinkType = parseSinkType(args.type);
		const { jurisdiction } = args;

		const sinkConfig: CreateSinkRequest = {
			name: sinkName,
			type: sinkType,
			config: {
				bucket: args.bucket,
				...(jurisdiction && { jurisdiction }),
			},
		};

		if (args.format || args.compression || args.targetRowGroupSize) {
			let formatConfig: SinkFormat;
			if (args.format === "json") {
				formatConfig = {
					type: "json",
					...(isJsonCompression(args.compression) && {
						compression: args.compression,
					}),
				};
			} else {
				formatConfig = {
					type: "parquet",
					compression: isParquetCompression(args.compression)
						? args.compression
						: SINK_DEFAULTS.format.compression,
					...(args.targetRowGroupSize && {
						row_group_bytes:
							parseInt(args.targetRowGroupSize.replace(/MB$/i, "")) *
							1024 *
							1024,
					}),
				};
			}
			sinkConfig.format = formatConfig;
		}

		if (args.path) {
			sinkConfig.config.path = args.path;
		}
		if (args.partitioning && sinkType === "r2") {
			sinkConfig.config.partitioning = {
				time_pattern: args.partitioning,
			};
		}

		if (args.rollSize || args.rollInterval) {
			let file_size_bytes: number | undefined =
				SINK_DEFAULTS.rolling_policy.file_size_bytes;
			let interval_seconds: number =
				SINK_DEFAULTS.rolling_policy.interval_seconds;

			if (args.rollSize) {
				file_size_bytes = args.rollSize * 1024 * 1024;
			}
			if (args.rollInterval) {
				interval_seconds = args.rollInterval;
			}

			sinkConfig.config.rolling_policy = {
				...(file_size_bytes !== undefined && { file_size_bytes }),
				interval_seconds,
			};
		}

		if (sinkType === "r2") {
			if (args.accessKeyId && args.secretAccessKey) {
				// Use provided credentials
				sinkConfig.config.credentials = {
					access_key_id: args.accessKeyId,
					secret_access_key: args.secretAccessKey,
				};
			} else {
				// Use OAuth flow to generate credentials
				const auth = await authorizeR2Bucket(
					config,
					sinkName,
					accountId,
					args.bucket,
					{ jurisdiction }
				);
				sinkConfig.config.credentials = {
					access_key_id: auth.accessKeyId,
					secret_access_key: auth.secretAccessKey,
				};
			}
		}

		if (sinkType === "r2_data_catalog") {
			sinkConfig.config.namespace = args.namespace;
			sinkConfig.config.table_name = args.table;
			sinkConfig.config.token = args.catalogToken;
		}

		logger.log(`🌀 Creating sink '${sinkName}'...`);

		let sink;
		try {
			sink = await createSink(config, sinkConfig);
		} catch (error) {
			// Extract user-friendly error message
			let errorMessage = "Unknown error occurred";
			if (error && typeof error === "object") {
				const errorObj = error as {
					notes?: Array<{ text?: string }>;
					message?: string;
				};
				if (
					errorObj.notes &&
					Array.isArray(errorObj.notes) &&
					errorObj.notes[0]?.text
				) {
					errorMessage = errorObj.notes[0].text;
				} else if (error instanceof Error) {
					errorMessage = error.message;
				}
			}

			throw new UserError(
				`Failed to create sink '${sinkName}': ${errorMessage}`,
				{ telemetryMessage: "pipelines sinks create failed" }
			);
		}

		logger.log(
			`✨ Successfully created sink '${sink.name}' with id '${sink.id}'.`
		);

		const sinkWithDefaults = applyDefaultsToSink(sink);

		displaySinkConfiguration(sinkWithDefaults, "Creation Summary", {
			includeTimestamps: false,
		});
	},
});
