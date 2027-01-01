import * as z from "zod";
import { WORKFLOW_JURISDICTIONS } from "./exports";
import { ARTIFACTS_EVENT_TYPES } from "./workflow-events";
import type {
	FederatedCredentialBinding,
	SendEmailBinding,
	VpcNetworkBinding,
} from "./bindings";
import type { Settings } from "./types";
import type { ContainerConfig, WorkerConfig } from "./types";

const RemoteBindingDevSchema = z.strictObject({
	remote: z.boolean().optional(),
});

export const AssetsSchema = z.strictObject({
	htmlHandling: z
		.enum([
			"auto-trailing-slash",
			"drop-trailing-slash",
			"force-trailing-slash",
			"none",
		])
		.optional(),
	notFoundHandling: z
		.enum(["single-page-application", "404-page", "none"])
		.optional(),
	basePath: z.string().optional(),
	runWorkerFirst: z.union([z.array(z.string()), z.boolean()]).optional(),
});

export const BrowserBindingSchema = z.strictObject({
	type: z.literal("browser"),
	dev: RemoteBindingDevSchema.optional(),
});

export const AnalyticsSqlBindingSchema = z.strictObject({
	type: z.literal("analytics-sql"),
	dev: RemoteBindingDevSchema.optional(),
});

export const WorkerBindingSchema = z.strictObject({
	type: z.literal("worker"),
	worker: z.string(),
	exportName: z.string().optional(),
	props: z.record(z.string(), z.unknown()).optional(),
	dev: RemoteBindingDevSchema.optional(),
});

export const WorkflowBindingSchema = z.strictObject({
	type: z.literal("workflow"),
	name: z.string(),
	worker: z.string(),
	exportName: z.string(),
});

export const D1BindingSchema = z.strictObject({
	type: z.literal("d1"),
	name: z.string().optional(),
	id: z.string().optional(),
	jurisdiction: z.string().optional(),
	dev: RemoteBindingDevSchema.optional(),
});

export const KvBindingSchema = z.strictObject({
	type: z.literal("kv"),
	id: z.string().optional(),
	// TODO: name support not yet implemented
	// name: z.string().optional(),
	dev: RemoteBindingDevSchema.optional(),
});

const PipelineBindingSchema = z.strictObject({
	type: z.literal("pipeline"),
	streamId: z.string(),
	dev: RemoteBindingDevSchema.optional(),
});

const K2BindingSchema = z.strictObject({
	type: z.literal("k2"),
	id: z.string(),
	dev: RemoteBindingDevSchema.optional(),
});

export const QueueBindingSchema = z.strictObject({
	type: z.literal("queue"),
	name: z.string().optional(),
	deliveryDelay: z.number().optional(),
	dev: RemoteBindingDevSchema.optional(),
});

export const R2BindingSchema = z.strictObject({
	type: z.literal("r2"),
	name: z.string().optional(),
	jurisdiction: z.string().optional(),
	dev: RemoteBindingDevSchema.extend({
		experimentalS3Credentials: z
			// AWS SDK may add additional keys as internal metadata like `$source`.
			.object({
				accessKeyId: z.string(),
				secretAccessKey: z.string(),
			})
			.optional(),
	}).optional(),
});

export const AnalyticsEngineDatasetBindingSchema = z.strictObject({
	type: z.literal("analytics-engine-dataset"),
	name: z.string().optional(),
	dev: RemoteBindingDevSchema.optional(),
});

export const FlagshipBindingSchema = z.strictObject({
	type: z.literal("flagship"),
	id: z.string().optional(),
	dev: RemoteBindingDevSchema.optional(),
});

export const RealtimeKitBindingSchema = z.strictObject({
	type: z.literal("realtime-kit"),
	id: z.string(),
	dev: RemoteBindingDevSchema.optional(),
});

export const HyperdriveBindingSchema = z.strictObject({
	type: z.literal("hyperdrive"),
	id: z.string(),
	dev: RemoteBindingDevSchema.extend({
		connectionString: z.string().optional(),
	}).optional(),
});

export const KnownBindingSchema = z.discriminatedUnion("type", [
	z.strictObject({
		type: z.literal("agent-memory"),
		namespace: z.string(),
		dev: RemoteBindingDevSchema.optional(),
	}),
	z.strictObject({
		type: z.literal("ai"),
		dev: RemoteBindingDevSchema.optional(),
	}),
	z.strictObject({
		type: z.literal("ai-search"),
		name: z.string(),
		dev: RemoteBindingDevSchema.optional(),
	}),
	z.strictObject({
		type: z.literal("ai-search-namespace"),
		namespace: z.string(),
		dev: RemoteBindingDevSchema.optional(),
	}),
	AnalyticsEngineDatasetBindingSchema,
	z.strictObject({
		type: z.literal("artifacts"),
		namespace: z.string(),
		dev: RemoteBindingDevSchema.optional(),
	}),
	z.strictObject({ type: z.literal("assets") }),
	BrowserBindingSchema,
	AnalyticsSqlBindingSchema,
	D1BindingSchema,
	z.strictObject({
		type: z.literal("dispatch-namespace"),
		namespace: z.string().optional(),
		outbound: z
			.strictObject({
				worker: z.string(),
				parameters: z.array(z.string()).optional(),
			})
			.optional(),
		dev: RemoteBindingDevSchema.optional(),
	}),
	z.strictObject({
		type: z.literal("durable-object"),
		worker: z.string(),
		exportName: z.string(),
	}),
	FlagshipBindingSchema,
	RealtimeKitBindingSchema,
	HyperdriveBindingSchema,
	z.strictObject({
		type: z.literal("images"),
		dev: RemoteBindingDevSchema.optional(),
	}),
	z.strictObject({ type: z.literal("json"), value: z.json() }),
	KvBindingSchema,
	z.strictObject({ type: z.literal("logfwdr"), destination: z.string() }),
	z.strictObject({
		type: z.literal("media"),
		dev: RemoteBindingDevSchema.optional(),
	}),
	z.strictObject({
		type: z.literal("otlp"),
		dev: RemoteBindingDevSchema.optional(),
	}),
	z.strictObject({
		type: z.literal("mtls-certificate"),
		id: z.string(),
		dev: RemoteBindingDevSchema.optional(),
	}),
	PipelineBindingSchema,
	K2BindingSchema,
	QueueBindingSchema,
	z.strictObject({
		type: z.literal("rate-limit"),
		namespace: z.string(),
		simple: z.strictObject({
			limit: z.number(),
			period: z.union([z.literal(10), z.literal(60)]),
		}),
		scope: z.literal("global").optional(),
	}),
	R2BindingSchema,
	z.strictObject({ type: z.literal("secret") }),
	z.strictObject({
		type: z.literal("secrets-store-secret"),
		storeId: z.string(),
		secretName: z.string(),
	}),
	z
		.strictObject({
			type: z.literal("send-email"),
			destinationAddress: z.string().optional(),
			allowedDestinationAddresses: z.array(z.string()).optional(),
			allowedSenderAddresses: z.array(z.string()).optional(),
			dev: RemoteBindingDevSchema.optional(),
		})
		.refine(
			(value): value is SendEmailBinding =>
				value.destinationAddress === undefined ||
				value.allowedDestinationAddresses === undefined,
			{
				message:
					'"send-email" bindings cannot specify both "destinationAddress" and "allowedDestinationAddresses"',
			}
		),
	z.strictObject({
		type: z.literal("stream"),
		dev: RemoteBindingDevSchema.optional(),
	}),
	z.strictObject({ type: z.literal("text"), value: z.string() }),
	z.strictObject({
		type: z.literal("vectorize"),
		name: z.string(),
		dev: RemoteBindingDevSchema.optional(),
	}),
	z.strictObject({ type: z.literal("version-metadata") }),
	z.strictObject({
		type: z.literal("vpc-service"),
		id: z.string(),
		dev: RemoteBindingDevSchema.optional(),
	}),
	z.strictObject({
		type: z.literal("oidc-token"),
		// The same rule as Wrangler's validation and the API: printable ASCII, no whitespace.
		audience: z
			.string()
			.min(1)
			.max(2048)
			.regex(/^[\x21-\x7e]+$/),
		alg: z.enum(["ES256", "RS256"]).optional(),
		// There's no local signer: `dev.remote` signs real tokens, as worker:<tag>:dev.
		dev: RemoteBindingDevSchema.optional(),
	}),
	// Only the shape: the API validates each field's format. As for an OIDC token,
	// there's no local signer: `dev.remote` exchanges a worker:<tag>:dev token.
	z.discriminatedUnion("provider", [
		z.strictObject({
			type: z.literal("federated-credential"),
			provider: z.literal("aws"),
			roleArn: z.string(),
			region: z.string(),
			audience: z.string().optional(),
			dev: RemoteBindingDevSchema.optional(),
		}),
		z
			.strictObject({
				type: z.literal("federated-credential"),
				provider: z.literal("gcp"),
				workloadIdentityProvider: z.string(),
				serviceAccount: z.string().optional(),
				scopes: z.array(z.string()).optional(),
				subject: z.string().optional(),
				targetUrl: z.string().optional(),
				audience: z.string().optional(),
				dev: RemoteBindingDevSchema.optional(),
			})
			.refine(
				(value) =>
					value.targetUrl === undefined ||
					(value.serviceAccount !== undefined &&
						value.scopes === undefined &&
						value.subject === undefined),
				{
					message: `"federated-credential" bindings with provider "gcp" that set "targetUrl" must also set "serviceAccount", and can't set "scopes" or "subject"`,
				}
			)
			.refine(
				(value): value is FederatedCredentialBinding<"gcp"> =>
					value.targetUrl !== undefined ||
					value.subject === undefined ||
					(value.serviceAccount !== undefined && value.scopes !== undefined),
				{
					message: `"federated-credential" bindings with provider "gcp" that set "subject" must also set "serviceAccount" and "scopes"`,
				}
			),
		z.strictObject({
			type: z.literal("federated-credential"),
			provider: z.literal("anthropic"),
			organizationId: z.string(),
			federationRuleId: z.string(),
			serviceAccountId: z.string().optional(),
			workspaceId: z.string().optional(),
			audience: z.string().optional(),
			dev: RemoteBindingDevSchema.optional(),
		}),
		z.strictObject({
			type: z.literal("federated-credential"),
			provider: z.literal("openai"),
			identityProviderId: z.string(),
			serviceAccountId: z.string(),
			audience: z.string().optional(),
			dev: RemoteBindingDevSchema.optional(),
		}),
	]),
	z
		.strictObject({
			type: z.literal("vpc-network"),
			tunnelId: z.string().optional(),
			networkId: z.string().optional(),
			dev: RemoteBindingDevSchema.optional(),
		})
		.refine(
			(value): value is VpcNetworkBinding =>
				(value.tunnelId !== undefined) !== (value.networkId !== undefined),
			{
				error: ({ input }) => {
					const value = input as {
						tunnelId?: string;
						networkId?: string;
					};
					return value.tunnelId !== undefined && value.networkId !== undefined
						? `"vpc-network" bindings must specify exactly one of "tunnelId" or "networkId", not both`
						: `"vpc-network" bindings must specify either "tunnelId" or "networkId"`;
				},
			}
		),
	WorkerBindingSchema,
	z.strictObject({ type: z.literal("worker-loader") }),
	WorkflowBindingSchema,
]);

export const UnsafeBindingSchema = z.looseObject({
	type: z.templateLiteral(["unsafe:", z.string().min(1)]),
	dev: z
		.strictObject({
			plugin: z.strictObject({
				package: z.string(),
				name: z.string(),
			}),
			options: z.record(z.string(), z.unknown()).optional(),
		})
		.optional(),
});

type BindingInput =
	| z.input<typeof KnownBindingSchema>
	| z.input<typeof UnsafeBindingSchema>;
type BindingOutput =
	| z.output<typeof KnownBindingSchema>
	| z.output<typeof UnsafeBindingSchema>;

export const BindingSchema = z.unknown().transform((value, ctx) => {
	const isUnsafe =
		typeof value === "object" &&
		value !== null &&
		"type" in value &&
		typeof value.type === "string" &&
		value.type.startsWith("unsafe:");

	const schema = isUnsafe ? UnsafeBindingSchema : KnownBindingSchema;
	const result = schema.safeParse(value);

	if (!result.success) {
		ctx.issues.push(...(result.error.issues as unknown as typeof ctx.issues));
		return z.NEVER;
	}

	return result.data;
}) as z.ZodType<BindingOutput, BindingInput>;

export function isParsedUnsafeBinding(
	binding: BindingOutput
): binding is z.output<typeof UnsafeBindingSchema> {
	return binding.type.startsWith("unsafe:");
}

const CacheSchema = z.strictObject({
	enabled: z.boolean(),
	crossVersionCache: z.boolean().optional(),
});

/**
 * Binding types that can only be defined once per worker.
 */
export const SINGLETON_BINDING_TYPES: ReadonlySet<string> = new Set([
	"ai",
	"assets",
	"browser",
	"analytics-sql",
	"images",
	"media",
	"otlp",
	"stream",
	"version-metadata",
]);

const listFormatter = new Intl.ListFormat("en-US");

export function validateSingletonBindings(
	env: Record<string, { type: string }>,
	ctx: z.RefinementCtx
) {
	const seen = new Set<string>();
	const duplicates = new Set<string>();

	for (const binding of Object.values(env)) {
		const type = binding.type;

		if (SINGLETON_BINDING_TYPES.has(type)) {
			if (seen.has(type)) {
				duplicates.add(type);
			}

			seen.add(type);
		}
	}

	if (duplicates.size > 0) {
		ctx.addIssue({
			code: "custom",
			message: `${listFormatter.format([...duplicates].sort())} bindings can only be defined once`,
		});
	}
}

const EnvSchema = z
	.record(z.string(), BindingSchema)
	.superRefine(validateSingletonBindings)
	.optional();

const ContainerImageDockerfileSchema = z.strictObject({
	dockerfile: z.string().min(1),
	buildContext: z.string().optional(),
	buildVars: z.record(z.string(), z.string()).optional(),
});

const ContainerImageReferenceSchema = z.strictObject({
	reference: z.string().min(1),
});

const ContainerImageLocalReferenceSchema = z.strictObject({
	localReference: z.string().min(1),
});

const ContainerImageSchema = z.union([
	ContainerImageDockerfileSchema,
	ContainerImageReferenceSchema,
]);

const BuildOutputContainerImageSchema = z.union([
	ContainerImageReferenceSchema,
	ContainerImageLocalReferenceSchema,
]);

const DurableObjectContainerImageJurisdictionsSchema = z
	.array(z.enum(["eu", "fedramp", "retail", "us"]))
	.min(1)
	.refine((value) => new Set(value).size === value.length, {
		message: "must not list a jurisdiction more than once",
	})
	.optional();

const DurableObjectContainerImageSchema = z.union([
	ContainerImageDockerfileSchema.extend({
		jurisdictions: DurableObjectContainerImageJurisdictionsSchema,
	}),
	ContainerImageReferenceSchema.extend({
		jurisdictions: DurableObjectContainerImageJurisdictionsSchema,
	}),
]);

const BuildOutputDurableObjectContainerImageSchema = z.union([
	ContainerImageReferenceSchema.extend({
		jurisdictions: DurableObjectContainerImageJurisdictionsSchema,
	}),
	ContainerImageLocalReferenceSchema.extend({
		jurisdictions: DurableObjectContainerImageJurisdictionsSchema,
	}),
]);

const VALID_ROLLOUT_STEP_PERCENTAGES = new Set([5, 10, 20, 25, 50, 100]);

const ContainerRolloutStepPercentageSchema = z
	.union([z.number(), z.array(z.number())])
	.superRefine((stepPercentage, ctx) => {
		if (typeof stepPercentage === "number") {
			if (!VALID_ROLLOUT_STEP_PERCENTAGES.has(stepPercentage)) {
				ctx.addIssue({
					code: "custom",
					message:
						"A rollout step percentage must be one of 5, 10, 20, 25, 50, or 100",
				});
			}
			return;
		}

		if (stepPercentage.length === 0) {
			ctx.addIssue({
				code: "custom",
				message: "A rollout must contain at least one step percentage",
			});
			return;
		}

		for (const [index, step] of stepPercentage.entries()) {
			if (step < 10 || step > 100) {
				ctx.addIssue({
					code: "custom",
					path: [index],
					message: "Rollout step percentages must be between 10 and 100",
				});
			}
			const previousStep = stepPercentage[index - 1];
			if (previousStep !== undefined && step < previousStep) {
				ctx.addIssue({
					code: "custom",
					path: [index],
					message: "Rollout step percentages must be in ascending order",
				});
			}
		}

		const lastIndex = stepPercentage.length - 1;
		if (stepPercentage[lastIndex] !== 100) {
			ctx.addIssue({
				code: "custom",
				path: [lastIndex],
				message: "The final rollout step percentage must be 100",
			});
		}
	});

function validateContainerRelationships(
	container: Pick<
		Extract<ContainerConfig, { image: unknown }>,
		"maxInstances" | "rollout"
	>,
	ctx: z.RefinementCtx
): void {
	const stepPercentage = container.rollout?.stepPercentage;
	if (
		Array.isArray(stepPercentage) &&
		container.maxInstances !== undefined &&
		stepPercentage.length > container.maxInstances
	) {
		ctx.addIssue({
			code: "custom",
			path: ["rollout", "stepPercentage"],
			message:
				"A rollout cannot contain more steps than the maximum number of instances",
		});
	}
}

const ContainerObservabilityBaseSchema = z.strictObject({
	enabled: z.boolean().optional(),
	logs: z.strictObject({ enabled: z.boolean().optional() }).optional(),
});

const StandardContainerObservabilitySchema = z.union([
	ContainerObservabilityBaseSchema.extend({
		targetInstancePercentage: z.number().min(0).max(100).optional(),
	}),
	ContainerObservabilityBaseSchema.extend({
		targetInstanceCount: z.number().int().nonnegative().optional(),
	}),
]);

const BaseContainerSchema = z.strictObject({
	name: z.string().min(1),
	unsafe: z.record(z.string(), z.unknown()).optional(),
	ssh: z
		.strictObject({
			enabled: z.boolean(),
			port: z.number().int().min(1).max(65_535).optional(),
		})
		.optional(),
	authorizedKeys: z
		.array(z.strictObject({ name: z.string(), publicKey: z.string() }))
		.optional(),
});

const StandardContainerBaseSchema = BaseContainerSchema.extend({
	observability: StandardContainerObservabilitySchema.optional(),
	maxInstances: z.number().int().nonnegative().optional(),
	instanceType: z
		.union([
			z.enum([
				"basic",
				"lite",
				"standard-1",
				"standard-2",
				"standard-3",
				"standard-4",
			]),
			z.strictObject({
				vcpu: z.number().min(0.0625).optional(),
				memoryMib: z.number().nonnegative().optional(),
				diskMb: z.number().nonnegative().optional(),
			}),
		])
		.optional(),
	schedulingPolicy: z.enum(["default", "regional"]).optional(),
	constraints: z
		.strictObject({
			regions: z
				.array(
					z.enum([
						"ENAM",
						"WNAM",
						"EEUR",
						"WEUR",
						"APAC",
						"SAM",
						"ME",
						"OC",
						"AFR",
					])
				)
				.optional(),
			jurisdiction: z.enum(["eu", "fedramp", "us"]).optional(),
		})
		.optional(),
	rollout: z
		.strictObject({
			kind: z.enum(["full-auto", "none", "full-manual"]).optional(),
			stepPercentage: ContainerRolloutStepPercentageSchema.optional(),
			activeGracePeriod: z.number().nonnegative().optional(),
		})
		.optional(),
});

const DurableObjectContainerBaseSchema = BaseContainerSchema.extend({
	schedulingPolicy: z.literal("durable-object"),
	observability: ContainerObservabilityBaseSchema.optional(),
});

/**
 * Container schema — parses Container objects from user-authored
 * `cloudflare.config.ts` files. Dockerfiles are built by the consuming build
 * tool.
 */
export const ContainerConfigSchema = z.union([
	StandardContainerBaseSchema.extend({
		image: ContainerImageSchema,
	}).superRefine(validateContainerRelationships),
	DurableObjectContainerBaseSchema.extend({
		images: z.record(z.string(), DurableObjectContainerImageSchema).optional(),
	}),
]);

export type ParsedContainerConfig = z.output<typeof ContainerConfigSchema>;

/**
 * Build output Container schema — parses `container.config.json` files in the
 * Build Output Specification, after any Dockerfile has been built into a local
 * image reference.
 */
export const BuildOutputContainerConfigSchema = z.union([
	StandardContainerBaseSchema.extend({
		image: BuildOutputContainerImageSchema,
	}).superRefine(validateContainerRelationships),
	DurableObjectContainerBaseSchema.extend({
		images: z
			.record(z.string(), BuildOutputDurableObjectContainerImageSchema)
			.optional(),
	}),
]);

export type ParsedBuildOutputContainerConfig = z.output<
	typeof BuildOutputContainerConfigSchema
>;

// `state` defaults to `"created"` (live) when omitted. Tombstones use one of
// `"deleted"`, `"renamed"`, `"transferred"`; `"expecting-transfer"` is a live
// entry awaiting incoming data via the two-phase cross-script transfer flow.
export const DurableObjectCreatedExportSchema = z.strictObject({
	type: z.literal("durable-object"),
	state: z.literal("created").optional(),
	storage: z.enum(["sqlite", "legacy-kv"]),
	container: z.string().optional(),
});

export const DurableObjectDeletedExportSchema = z.strictObject({
	type: z.literal("durable-object"),
	state: z.literal("deleted"),
});

export const DurableObjectRenamedExportSchema = z.strictObject({
	type: z.literal("durable-object"),
	state: z.literal("renamed"),
	renamedTo: z.string(),
});

export const DurableObjectTransferredExportSchema = z.strictObject({
	type: z.literal("durable-object"),
	state: z.literal("transferred"),
	transferredTo: z.string(),
});

export const DurableObjectExpectingTransferExportSchema = z.strictObject({
	type: z.literal("durable-object"),
	state: z.literal("expecting-transfer"),
	storage: z.enum(["sqlite", "legacy-kv"]),
	transferFrom: z.string(),
	container: z.string().optional(),
});

export const WorkerEntrypointExportSchema = z.strictObject({
	type: z.literal("worker"),
	cache: z.strictObject({ enabled: z.boolean() }).optional(),
});

const WorkflowRetentionSchema = z.union([
	z.number().int().min(1),
	z.string().min(1),
]);

export const ArtifactsEventTypeSchema = z.enum(ARTIFACTS_EVENT_TYPES);
export const ArtifactsEventSubscriptionSchema = z.strictObject({
	type: ArtifactsEventTypeSchema,
	filter: z
		.strictObject({
			namespace: z.string().min(1).optional(),
			repoName: z.string().min(1).optional(),
		})
		.optional(),
});

export const WorkflowExportSchema = z.strictObject({
	type: z.literal("workflow"),
	events: z.array(ArtifactsEventSubscriptionSchema).optional(),
	name: z.string(),
	limits: z
		.strictObject({ steps: z.number().int().min(1).optional() })
		.optional(),
	concurrency: z
		.strictObject({ limit: z.number().int().min(1).optional() })
		.optional(),
	schedules: z
		.union([z.string().min(1), z.array(z.string().min(1)).min(1)])
		.optional(),
	defaultRetention: z
		.strictObject({
			successRetention: WorkflowRetentionSchema.optional(),
			errorRetention: WorkflowRetentionSchema.optional(),
		})
		.optional(),
	jurisdiction: z.enum(WORKFLOW_JURISDICTIONS).optional(),
});

// Containers are only supported on the SQLite storage engine, so each live
// variant enters the union split by `storage`: `container` exists on the
// `sqlite` branch and is absent from the `legacy-kv` one. Splitting rather than
// validating the pair keeps the inferred type honest, so `container` on a
// `legacy-kv` export is a type error and not just a parse failure. The branches
// are derived from the exported variants above, which stay unsplit so that
// consumers such as miniflare can keep extending them as single objects.
const DurableObjectCreatedSqliteExportSchema =
	DurableObjectCreatedExportSchema.extend({ storage: z.literal("sqlite") });
const DurableObjectCreatedLegacyKvExportSchema =
	DurableObjectCreatedExportSchema.omit({ container: true }).extend({
		storage: z.literal("legacy-kv"),
	});
const DurableObjectExpectingTransferSqliteExportSchema =
	DurableObjectExpectingTransferExportSchema.extend({
		storage: z.literal("sqlite"),
	});
const DurableObjectExpectingTransferLegacyKvExportSchema =
	DurableObjectExpectingTransferExportSchema.omit({ container: true }).extend({
		storage: z.literal("legacy-kv"),
	});

export const ExportSchema = z.union([
	DurableObjectCreatedSqliteExportSchema,
	DurableObjectCreatedLegacyKvExportSchema,
	DurableObjectDeletedExportSchema,
	DurableObjectRenamedExportSchema,
	DurableObjectTransferredExportSchema,
	DurableObjectExpectingTransferSqliteExportSchema,
	DurableObjectExpectingTransferLegacyKvExportSchema,
	WorkerEntrypointExportSchema,
	WorkflowExportSchema,
]);

const LimitsSchema = z.strictObject({
	cpuMs: z.number().optional(),
	subrequests: z.number().optional(),
});

const ObservabilitySchema = z.strictObject({
	enabled: z.boolean().optional(),
	headSamplingRate: z.number().optional(),
	redactQueryString: z.boolean().optional(),
	issues: z.strictObject({ enabled: z.boolean().optional() }).optional(),
	logs: z
		.strictObject({
			enabled: z.boolean().optional(),
			headSamplingRate: z.number().optional(),
			invocationLogs: z.boolean().optional(),
			persist: z.boolean().optional(),
			destinations: z.array(z.string()).optional(),
		})
		.optional(),
	traces: z
		.strictObject({
			enabled: z.boolean().optional(),
			headSamplingRate: z.number().optional(),
			persist: z.boolean().optional(),
			destinations: z.array(z.string()).optional(),
		})
		.optional(),
});

const AccessSchema = z.strictObject({
	dev: z
		.strictObject({
			aud: z.string(),
			identity: z.record(z.string(), z.unknown()).optional(),
		})
		.optional(),
});

const ImagesSchema = z.strictObject({
	urlTransformations: z
		.strictObject({
			enabled: z.boolean(),
			allowedOrigins: z
				.array(
					z
						.string()
						.min(1)
						.refine((origin) => !origin.includes(","), {
							message: "Allowed origins must not contain commas",
						})
						.refine((origin) => !/^https?:\/\//i.test(origin), {
							message: "Allowed origins must be hostnames without a protocol",
						})
				)
				.min(1)
				.max(10)
				.refine((origins) => origins.length === 1 || !origins.includes("*"), {
					message: 'Allowed origins must not combine "*" with other origins',
				})
				.optional(),
		})
		.optional(),
});

const PlacementSchema = z.union([
	z.strictObject({
		mode: z.enum(["off", "smart"]),
		hint: z.string().optional(),
	}),
	z.strictObject({
		mode: z.literal("targeted").optional(),
		region: z.string(),
	}),
	z.strictObject({
		mode: z.literal("targeted").optional(),
		host: z.string(),
	}),
	z.strictObject({
		mode: z.literal("targeted").optional(),
		hostname: z.string(),
	}),
]);

export const TailConsumerSchema = z.strictObject({
	worker: z.string(),
});

export const ExperimentalSchema = z.strictObject({
	streamingTailConsumers: z.array(TailConsumerSchema).optional(),
	/** @internal */
	firstPartyWorker: z.boolean().optional(),
});

const TriggerSchema = z.discriminatedUnion("type", [
	z.strictObject({
		type: z.literal("email"),
		addresses: z.array(z.string()),
	}),
	z.strictObject({
		type: z.literal("fetch"),
		pattern: z.string(),
		zone: z.string().optional(),
	}),
	z.strictObject({
		type: z.literal("queue"),
		name: z.string(),
		deadLetterQueue: z.string().optional(),
		maxBatchSize: z.number().optional(),
		maxBatchTimeout: z.number().optional(),
		maxConcurrency: z.number().optional(),
		maxRetries: z.number().optional(),
		retryDelay: z.number().optional(),
		visibilityTimeoutMs: z.number().optional(),
	}),
	z.strictObject({
		type: z.literal("scheduled"),
		schedule: z.string(),
	}),
	z.discriminatedUnion("protocol", [
		z.strictObject({
			type: z.literal("connect"),
			protocol: z.literal("tcp"),
			port: z.number(),
			address: z.string().optional(),
		}),
		z.strictObject({
			type: z.literal("connect"),
			protocol: z.literal("udp"),
			port: z.number(),
			address: z.string().optional(),
			idleTimeoutMs: z.number().int().min(0).max(0xffffffff).optional(),
			maxPendingBytes: z.number().int().min(0).max(0xffffffff).optional(),
		}),
	]),
]);

const UnsafeSchema = z.strictObject({
	metadata: z.record(z.string(), z.unknown()).optional(),
	capnp: z
		.union([
			z.strictObject({
				basePath: z.string(),
				sourceSchemas: z.array(z.string()),
				compiledSchema: z.never().optional(),
			}),
			z.strictObject({
				basePath: z.never().optional(),
				sourceSchemas: z.never().optional(),
				compiledSchema: z.string(),
			}),
		])
		.optional(),
});

const DomainSchema = z.union([
	z.string(),
	z
		.strictObject({
			hostname: z.string(),
			production: z.boolean(),
			previews: z.boolean(),
		})
		.refine((domain) => domain.production || domain.previews, {
			message: "At least one of production or previews must be enabled.",
		}),
]);

const WorkersDevSchema = z.union([
	z.boolean(),
	z
		.strictObject({
			url: z.boolean().optional(),
			email: z.boolean().optional(),
		})
		.refine(
			// Written out, not as `WorkersDev`: that type is not exported, and packages that
			// derive types from this schema could not name it. The drift check compares them.
			(
				value
			): value is
				| { url?: true; email?: boolean }
				| { url?: boolean; email?: false } =>
				value.url !== false || value.email !== true,
			{
				path: ["email"],
				message:
					'"workersDev.email" can\'t be true when "workersDev.url" is false, because the workers.dev email address needs the workers.dev URL.',
			}
		),
]);

/**
 * Base Worker schema — the set of fields shared between the user-authored
 * Worker config and the Worker config in the build output.
 */
const BaseWorkerSchema = z.strictObject({
	name: z.string(),
	compatibilityDate: z.string(),
	compatibilityFlags: z.array(z.string()).optional(),
	assets: AssetsSchema.optional(),
	domains: z.array(DomainSchema).optional(),
	triggers: z.array(TriggerSchema).optional(),
	tailConsumers: z.array(TailConsumerSchema).optional(),
	cache: CacheSchema.optional(),
	placement: PlacementSchema.optional(),
	limits: LimitsSchema.optional(),
	logpush: z.boolean().optional(),
	observability: ObservabilitySchema.optional(),
	access: AccessSchema.optional(),
	images: ImagesSchema.optional(),
	workersDev: WorkersDevSchema.optional(),
	previewUrls: z.boolean().optional(),
	experimental: ExperimentalSchema.optional(),
	unsafe: UnsafeSchema.optional(),
	// TODO: support previews
	env: EnvSchema,
	exports: z.record(z.string(), ExportSchema).optional(),
});

/** Add a location hint when an unknown field is recognized in another schema. */
function misplacedFieldError(
	issue: z.core.$ZodRawIssue,
	targetShape: z.ZodRawShape,
	location: string
): string | undefined {
	if (issue.code !== "unrecognized_keys") {
		return;
	}

	const hints = issue.keys
		.filter((key) => Object.hasOwn(targetShape, key))
		.map((key) => `${JSON.stringify(key)} belongs ${location}.`);
	if (hints.length === 0) {
		return;
	}

	const keys = issue.keys.map((key) => JSON.stringify(key)).join(", ");
	return `Unrecognized key${issue.keys.length === 1 ? "" : "s"}: ${keys}. ${hints.join(" ")}`;
}

/**
 * Worker schema — parses resolved Worker definitions, including standalone
 * Worker options. The config loader resolves `defineWorker()` references and
 * module entrypoints before parsing. Adds an optional string `entrypoint` field
 * to the base schema.
 */
export const WorkerConfigSchema = BaseWorkerSchema.extend({
	entrypoint: z.string().optional(),
});

export type ParsedWorkerConfig = z.output<typeof WorkerConfigSchema>;

/**
 * Settings schema — parses the account settings at the top level of
 * `cloudflare.config.ts`.
 */
export const SettingsSchema = z.object({
	accountId: z.string().optional(),
	complianceRegion: z.enum(["public", "fedramp-high"]).optional(),
});

export type ParsedSettings = z.output<typeof SettingsSchema>;

/**
 * Validate relationships between the fields of a Worker.
 *
 * The workers.dev email address needs the workers.dev URL. The URL defaults to
 * off when the Worker has fetch triggers or `domains`, so `email` can only be
 * on without `url` when the Worker has neither.
 *
 * This is not on the exported `WorkerConfigSchema`, because zod does not allow
 * `.pick()`, `.omit()` or `.partial()` on an object schema with a refinement.
 */
function validateWorkerRelationships(
	worker: Pick<
		z.output<typeof BaseWorkerSchema>,
		"workersDev" | "triggers" | "domains"
	>,
	ctx: z.RefinementCtx
): void {
	const { workersDev } = worker;
	if (
		typeof workersDev !== "object" ||
		workersDev.email !== true ||
		workersDev.url !== undefined
	) {
		return;
	}
	const hasFetchTriggers =
		worker.triggers?.some((trigger) => trigger.type === "fetch") ?? false;
	const hasDomains = (worker.domains?.length ?? 0) > 0;
	if (hasFetchTriggers || hasDomains) {
		ctx.addIssue({
			code: "custom",
			path: ["workersDev"],
			message:
				'"workersDev.email" is true, but "workersDev.url" defaults to false because the Worker has fetch triggers or "domains". Set "workersDev.url" to true, because the workers.dev email address needs the workers.dev URL.',
		});
	}
}

/** Validate relationships after resource definitions have been resolved to names. */
function validateConfigRelationships(
	config: {
		worker?: ParsedWorkerConfig;
		containers?: ParsedContainerConfig[];
	},
	ctx: z.RefinementCtx
): void {
	const firstIndexByName = new Map<string, number>();
	for (const [index, container] of (config.containers ?? []).entries()) {
		const firstIndex = firstIndexByName.get(container.name);
		if (firstIndex !== undefined) {
			ctx.addIssue({
				code: "custom",
				path: ["containers", index, "name"],
				message: `The Container name "${container.name}" is also used by \`containers[${firstIndex}]\`. Container names must be unique.`,
			});
			continue;
		}
		firstIndexByName.set(container.name, index);
	}

	const firstExportByContainerName = new Map<string, string>();
	for (const [exportName, workerExport] of Object.entries(
		config.worker?.exports ?? {}
	)) {
		if (
			workerExport.type !== "durable-object" ||
			!("container" in workerExport) ||
			workerExport.container === undefined
		) {
			continue;
		}

		const containerName = workerExport.container;
		const issuePath = ["worker", "exports", exportName, "container"];
		if (!firstIndexByName.has(containerName)) {
			ctx.addIssue({
				code: "custom",
				path: issuePath,
				message: `The referenced Container "${containerName}" is not included in the \`containers\` array.`,
			});
		}
		const firstExportName = firstExportByContainerName.get(containerName);
		if (firstExportName !== undefined) {
			ctx.addIssue({
				code: "custom",
				path: issuePath,
				message: `The Container "${containerName}" is already referenced by \`worker.exports.${firstExportName}\`. A Container can only be linked to one Durable Object.`,
			});
			continue;
		}
		firstExportByContainerName.set(containerName, exportName);
	}
}

/** Project-level placement hints do not apply to standalone Worker configs. */
const CloudflareConfigWorkerSchema = z
	.strictObject(WorkerConfigSchema.shape, {
		error: (issue): string | undefined =>
			misplacedFieldError(
				issue,
				CloudflareConfigSchema.shape,
				'at the top level of the config, outside "worker"'
			),
	})
	.superRefine(validateWorkerRelationships);

/** The resolved project configuration, including relationships between resources. */
export const CloudflareConfigSchema = z
	.strictObject(
		{
			...SettingsSchema.shape,
			worker: CloudflareConfigWorkerSchema.optional(),
			containers: z.array(ContainerConfigSchema).optional(),
		},
		{
			error: (issue): string | undefined =>
				misplacedFieldError(issue, WorkerConfigSchema.shape, 'inside "worker"'),
		}
	)
	.superRefine(validateConfigRelationships);

export type ParsedCloudflareConfig = z.output<typeof CloudflareConfigSchema>;

const BuildContextSchema = z.strictObject({
	isPreview: z.boolean(),
	mode: z.string().optional(),
});

/**
 * The tool that wrote a Build Output Specification tree, such as a framework
 * adapter or build plugin. Used only in diagnostics, never for deploy
 * behaviour.
 */
export const BuildOutputProducerSchema = z.strictObject({
	name: z.string(),
	version: z.string(),
});

export type ParsedBuildOutputProducer = z.output<
	typeof BuildOutputProducerSchema
>;

/**
 * The shape of the root `config.json` in the Build Output Specification.
 * Account settings are grouped under `settings` and build context under
 * `buildContext`. `settings` is omitted when there are none. `producer` is
 * optional because it doesn't affect what gets deployed.
 */
export const BuildOutputRootConfigSchema = z.strictObject({
	producer: BuildOutputProducerSchema.optional(),
	settings: z.strictObject(SettingsSchema.shape).optional(),
	buildContext: BuildContextSchema,
});

export type ParsedBuildOutputRootConfig = z.output<
	typeof BuildOutputRootConfigSchema
>;

export const ModuleTypeSchema = z.enum([
	"esm",
	"cjs",
	"python",
	"python-requirement",
	"wasm",
	"text",
	"data",
	"json",
	"sourcemap",
]);

export type ModuleType = z.output<typeof ModuleTypeSchema>;

const ManifestModulesSchema = z.record(
	z.string(),
	z.strictObject({ type: ModuleTypeSchema })
);

const ManifestSchema = z
	.strictObject({
		type: z.enum(["partial", "complete"]),
		mainModule: z.string(),
		modules: ManifestModulesSchema,
	})
	.superRefine((manifest, ctx) => {
		const mainModuleEntry = manifest.modules[manifest.mainModule];
		if (manifest.type === "complete" && mainModuleEntry === undefined) {
			ctx.addIssue({
				code: "custom",
				path: ["modules", manifest.mainModule],
				message: "A complete manifest must include its main module.",
			});
		}
		if (manifest.type === "partial" && mainModuleEntry !== undefined) {
			ctx.addIssue({
				code: "custom",
				path: ["modules", manifest.mainModule],
				message: "A partial manifest must not include its main module.",
			});
		}
	});

/**
 * Build output Worker schema — the shape of the Worker's `worker.config.json` in the
 * Build Output Specification. Adds an optional `manifest` field to the base
 * schema.
 */
export const BuildOutputWorkerConfigSchema = BaseWorkerSchema.extend({
	manifest: ManifestSchema.optional(),
});

export type ParsedBuildOutputWorkerConfig = z.output<
	typeof BuildOutputWorkerConfigSchema
>;

/**
 * Bidirectional drift check between {@link WorkerConfigSchema} and the
 * public {@link WorkerConfig} interface. The public `entrypoint` type accepts a
 * `WorkerModule` namespace, which the config loader replaces with its string
 * specifier before parsing. Excludes `env`, `exports`, and `workersDev`, which
 * deliberately differ:
 *
 * - `env`: see the separate unidirectional drift check below.
 *
 * - `exports`: see the separate resolved-reference drift check below.
 *
 * - `workersDev`: see the separate drift check below.
 */
type _ComparableInput = Omit<
	z.input<typeof WorkerConfigSchema>,
	"env" | "exports" | "workersDev"
>;
type _ComparableWorkerConfig = Omit<
	WorkerConfig,
	"entrypoint" | "env" | "exports" | "workersDev"
> & { entrypoint?: string };
type _AssertSchemaMatchesWorkerConfig = [
	_ComparableInput extends _ComparableWorkerConfig ? true : false,
	_ComparableWorkerConfig extends _ComparableInput ? true : false,
];
const _assertSchemaMatchesWorkerConfig: _AssertSchemaMatchesWorkerConfig = [
	true,
	true,
];
void _assertSchemaMatchesWorkerConfig;

/**
 * Drift checks between the schema and the public `workersDev` type. The schema
 * input is broader, so that it can report `email` on with `url` off with a
 * message that states the rule. The parsed output matches the public type.
 */
type _AssertSchemaWorkersDevMatchesWorkerConfig = [
	WorkerConfig["workersDev"] extends z.input<
		typeof WorkerConfigSchema
	>["workersDev"]
		? true
		: false,
	z.output<
		typeof WorkerConfigSchema
	>["workersDev"] extends WorkerConfig["workersDev"]
		? true
		: false,
	WorkerConfig["workersDev"] extends z.output<
		typeof WorkerConfigSchema
	>["workersDev"]
		? true
		: false,
];
const _assertSchemaWorkersDevMatchesWorkerConfig: _AssertSchemaWorkersDevMatchesWorkerConfig =
	[true, true, true];
void _assertSchemaWorkersDevMatchesWorkerConfig;

type _ResolvedBinding<TBinding> = TBinding extends {
	type: "durable-object" | "worker" | "workflow";
	worker: unknown;
}
	? Omit<TBinding, "worker"> & { worker: string }
	: TBinding;

type _ResolvedWorkerConfigEnv =
	| Record<
			string,
			Exclude<
				_ResolvedBinding<NonNullable<WorkerConfig["env"]>[string]>,
				false | null | undefined
			>
	  >
	| undefined;

/**
 * Drift checks between the schema and resolved public `env` types. The config
 * loader removes omitted bindings and replaces cross-Worker config references
 * with names before parsing. Schema input is otherwise intentionally broader
 * for bindings with cross-field validation.
 *
 * These checks catch fields or bindings that are missing, renamed, or typed
 * differently between the public definitions and the schema.
 */
type _AssertSchemaEnvMatchesWorkerConfig = [
	_ResolvedWorkerConfigEnv extends z.input<typeof WorkerConfigSchema>["env"]
		? true
		: false,
	z.output<typeof WorkerConfigSchema>["env"] extends _ResolvedWorkerConfigEnv
		? true
		: false,
	_ResolvedWorkerConfigEnv extends z.output<typeof WorkerConfigSchema>["env"]
		? true
		: false,
];
const _assertSchemaEnvMatchesWorkerConfig: _AssertSchemaEnvMatchesWorkerConfig =
	[true, true, true];
void _assertSchemaEnvMatchesWorkerConfig;

type _ResolvedExport<TExport> = TExport extends {
	type: "durable-object";
	storage: "sqlite";
}
	? Omit<TExport, "container"> & { container?: string }
	: TExport;

type _ResolvedWorkerConfigExports =
	| Record<
			string,
			_ResolvedExport<NonNullable<WorkerConfig["exports"]>[string]>
	  >
	| undefined;

/**
 * Drift checks between the schema and resolved public `exports` types.
 * Authored Durable Object exports may contain a Container config reference;
 * the config loader replaces it with a name before parsing.
 */
type _AssertSchemaExportsMatchWorkerConfig = [
	_ResolvedWorkerConfigExports extends z.input<
		typeof WorkerConfigSchema
	>["exports"]
		? true
		: false,
	z.output<
		typeof WorkerConfigSchema
	>["exports"] extends _ResolvedWorkerConfigExports
		? true
		: false,
	_ResolvedWorkerConfigExports extends z.output<
		typeof WorkerConfigSchema
	>["exports"]
		? true
		: false,
];
const _assertSchemaExportsMatchWorkerConfig: _AssertSchemaExportsMatchWorkerConfig =
	[true, true, true];
void _assertSchemaExportsMatchWorkerConfig;

/**
 * Bidirectional drift check between {@link ContainerConfigSchema} and the
 * public {@link ContainerConfig} interface.
 */
type _AssertInputContainerSchemaMatchesConfig = [
	z.input<typeof ContainerConfigSchema> extends ContainerConfig ? true : false,
	ContainerConfig extends z.input<typeof ContainerConfigSchema> ? true : false,
];
const _assertInputContainerSchemaMatchesConfig: _AssertInputContainerSchemaMatchesConfig =
	[true, true];
void _assertInputContainerSchemaMatchesConfig;

/**
 * Bidirectional drift check between {@link SettingsSchema} and the public
 * {@link Settings} interface.
 */
type _AssertInputSettingsSchemaMatchesConfig = [
	z.input<typeof SettingsSchema> extends Settings ? true : false,
	Settings extends z.input<typeof SettingsSchema> ? true : false,
];
const _assertInputSettingsSchemaMatchesConfig: _AssertInputSettingsSchemaMatchesConfig =
	[true, true];
void _assertInputSettingsSchemaMatchesConfig;
