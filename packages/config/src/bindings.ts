import type { WorkerReference } from "./definition";
import type {
	InferDurableNamespaces,
	InferExportsByType,
	InferWorkerEntrypointExports,
	UnwrapConfig,
} from "./inference";
import type { Json } from "./utils";
import type { PipelineRecord } from "cloudflare:pipelines";

// JSDoc is derived from `packages/workers-utils/src/config/environment.ts` — keep both in sync.

// ═══════════════════════════════════════════════════════════════════════════
// BINDING TYPES
// ═══════════════════════════════════════════════════════════════════════════

/** Options that control a binding during local development. */
export interface BindingDevOptions {
	/** Whether the binding should connect to the remote resource. */
	remote?: boolean;
}

export interface AgentMemoryBindingOptions {
	/** The user-chosen namespace name. Must exist in Cloudflare at deploy time. */
	namespace: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Agent Memory namespace binding. Each binding is scoped to a namespace and
 * allows agents to persist and recall memory.
 */
export interface AgentMemoryBinding extends AgentMemoryBindingOptions {
	type: "agent-memory";
}

export interface AiBindingOptions {
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Binding to the Workers AI project.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#workers-ai
 */
export interface AiBinding extends AiBindingOptions {
	type: "ai";
}

/**
 * Binding to the Workers AI project.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#workers-ai
 */
export interface TypedAiBinding<
	TAiModelList extends AiModelListType = AiModels,
> extends AiBinding {
	/** @internal Carries type parameters for inference */
	__typeParams: [TAiModelList];
}

export interface AiSearchBindingOptions {
	/** The user-chosen instance name. Must exist in Cloudflare at deploy time. */
	name: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * AI Search instance binding. Each binding is bound directly to a single
 * pre-existing instance within the "default" namespace.
 */
export interface AiSearchBinding extends AiSearchBindingOptions {
	type: "ai-search";
}

export interface AiSearchNamespaceBindingOptions {
	/** The user-chosen namespace name. Must exist in Cloudflare at deploy time. */
	namespace: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * AI Search namespace binding. Each binding is scoped to a namespace and
 * allows dynamic instance CRUD within it.
 */
export interface AiSearchNamespaceBinding extends AiSearchNamespaceBindingOptions {
	type: "ai-search-namespace";
}

export interface AnalyticsEngineDatasetBindingOptions {
	/** The name of this dataset to write to. */
	name?: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Binding to an Analytics Engine dataset.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#analytics-engine-datasets
 */
export interface AnalyticsEngineDatasetBinding extends AnalyticsEngineDatasetBindingOptions {
	type: "analytics-engine-dataset";
}

export interface ArtifactsBindingOptions {
	/** The namespace to use. */
	namespace: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Binding to an Artifacts instance. Artifacts provides git-compatible file
 * storage on Cloudflare Workers.
 */
export interface ArtifactsBinding extends ArtifactsBindingOptions {
	type: "artifacts";
}

/**
 * Binding to the Worker's static assets.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#assets
 */
export interface AssetsBinding {
	type: "assets";
}

export interface BrowserBindingOptions {
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Binding to a headless browser usable from the Worker.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#browser-rendering
 */
export interface BrowserBinding extends BrowserBindingOptions {
	type: "browser";
}

export interface AnalyticsSqlBindingOptions {
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * An Analytics SQL binding.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#analytics-sql
 */
export interface AnalyticsSqlBinding extends AnalyticsSqlBindingOptions {
	type: "analytics-sql";
}

export interface D1BindingOptions {
	/** The UUID of this D1 database (not required). */
	id?: string;
	/** The name of this D1 database. */
	name?: string;
	/** The jurisdiction where an automatically provisioned D1 database will be created. */
	jurisdiction?: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Binding to a D1 database.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#d1-databases
 */
export interface D1Binding extends D1BindingOptions {
	type: "d1";
}

export interface DispatchNamespaceBindingOptions {
	/** The namespace to bind to. */
	namespace?: string;
	/** Details about the outbound Worker which will handle outbound requests from your namespace. */
	outbound?: {
		/** Name of the Worker handling the outbound requests. */
		worker: string;
		/** (Optional) List of parameter names, for sending context from your dispatch Worker to the outbound handler. */
		parameters?: string[];
	};
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Binding to a Workers for Platforms dispatch namespace.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#dispatch-namespace-bindings-workers-for-platforms
 */
export interface DispatchNamespaceBinding extends DispatchNamespaceBindingOptions {
	type: "dispatch-namespace";
}

type ReferencedWorkerConfig<TWorker extends WorkerReference> =
	TWorker extends string ? never : UnwrapConfig<TWorker>;

type DurableObjectExportName<TWorker extends WorkerReference> =
	TWorker extends string
		? string
		: InferDurableNamespaces<ReferencedWorkerConfig<TWorker>>;

type WorkerEntrypointExportName<TWorker extends WorkerReference> =
	TWorker extends string
		? string
		: InferWorkerEntrypointExports<ReferencedWorkerConfig<TWorker>>;

type WorkflowExportName<TWorker extends WorkerReference> =
	TWorker extends string
		? string
		: InferExportsByType<ReferencedWorkerConfig<TWorker>, "workflow">;

export interface DurableObjectBindingOptions<
	TWorker extends WorkerReference = WorkerReference,
	TExportName extends DurableObjectExportName<TWorker> =
		DurableObjectExportName<TWorker>,
> {
	/** The name or config of the Worker that defines the Durable Object class. */
	worker: TWorker;
	/** The exported class name of the Durable Object. */
	exportName: TExportName;
}

/**
 * Binding to a Durable Object class. `worker` is the name or config of the
 * Worker that defines the class; `exportName` is the exported class name.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#durable-objects
 */
export interface DurableObjectBinding<
	TWorker extends WorkerReference = WorkerReference,
	TExportName extends DurableObjectExportName<TWorker> =
		DurableObjectExportName<TWorker>,
> extends DurableObjectBindingOptions<TWorker, TExportName> {
	type: "durable-object";
}

export interface FlagshipBindingOptions {
	/** The Flagship app ID to bind to. */
	id?: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/** Binding to a Flagship feature-flag service. */
export interface FlagshipBinding extends FlagshipBindingOptions {
	type: "flagship";
}

export interface RealtimeKitBindingOptions {
	/** The ID of the RealtimeKit app to bind to. */
	id: string;
	/** RealtimeKit has no local simulator. Set remote to true to use the remote app during development. */
	dev?: BindingDevOptions;
}

/** Binding to a RealtimeKit app. */
export interface RealtimeKitBinding extends RealtimeKitBindingOptions {
	type: "realtime-kit";
}

export interface HyperdriveBindingOptions {
	/** The ID of the Hyperdrive configuration. */
	id: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions & {
		/** The database connection string used during local development. */
		connectionString?: string;
	};
}

/**
 * Binding to a Hyperdrive configuration.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#hyperdrive
 */
export interface HyperdriveBinding extends HyperdriveBindingOptions {
	type: "hyperdrive";
}

export interface ImagesBindingOptions {
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Binding to Cloudflare Images.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#images
 */
export interface ImagesBinding extends ImagesBindingOptions {
	type: "images";
}

/**
 * Inline JSON value made available to the Worker on `env` under the
 * binding name.
 */
export interface JsonBinding<T extends Json = Json> {
	type: "json";
	/** The JSON value made available to the Worker. */
	value: T;
}

export interface KvBindingOptions {
	/** The ID of the KV namespace. */
	id?: string;
	// TODO: name support not yet implemented
	// name?: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Binding to a Workers KV namespace.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#kv-namespaces
 */
export interface KvBinding extends KvBindingOptions {
	type: "kv";
}

/**
 * Binding to a Workers KV namespace.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#kv-namespaces
 */
export interface TypedKvBinding<
	TKey extends string = string,
> extends KvBinding {
	/** @internal Carries type parameters for inference */
	__typeParams: [TKey];
}

export interface LogfwdrBindingOptions {
	/** The destination for this logged message. */
	destination: string;
}

/** Binding for forwarding logs to logfwdr. */
export interface LogfwdrBinding extends LogfwdrBindingOptions {
	type: "logfwdr";
}

export interface MediaBindingOptions {
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/** Binding to Cloudflare Media Transformations. */
export interface MediaBinding extends MediaBindingOptions {
	type: "media";
}

export interface OtlpBindingOptions {
	/** OTLP has no local simulator. Set remote to true to send traces to Workers Observability during development. */
	dev?: BindingDevOptions;
}

/** Binding that sends OpenTelemetry (OTLP) traces from the Worker to Workers Observability. */
export interface OtlpBinding extends OtlpBindingOptions {
	type: "otlp";
}

/** An OTLP `ExportTraceServiceRequest`: protobuf bytes, OTLP/JSON text, or an OTLP/JSON object. */
export type OtlpIngestPayload =
	| Uint8Array
	| ArrayBuffer
	| string
	| Record<string, unknown>;

/** Options for `OtlpIngester.ingest()`. */
export interface OtlpIngestOptions {
	/** Encoding of byte payloads. Defaults to protobuf for bytes and JSON for strings and objects. */
	contentType?: "application/x-protobuf" | "application/json";
}

/** The OTLP binding's RPC interface. Keep in sync with `OTLP_BINDING_TYPE` in Wrangler's type generation. */
export interface OtlpIngester {
	/**
	 * Ingests one OTLP traces export request.
	 * @param payload - The export request to ingest.
	 * @param options - How to decode the payload.
	 * @returns An empty response with the same status as OTLP/HTTP `POST /v1/traces`.
	 */
	ingest(
		payload: OtlpIngestPayload,
		options?: OtlpIngestOptions | null
	): Promise<Response>;
}

export interface MtlsCertificateBindingOptions {
	/** The UUID of the uploaded mTLS certificate. */
	id: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Binding to an uploaded mTLS certificate.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#mtls-certificates
 */
export interface MtlsCertificateBinding extends MtlsCertificateBindingOptions {
	type: "mtls-certificate";
}

export interface PipelineBindingOptions {
	/**
	 * The ID of the Pipelines stream to write to
	 */
	streamId: string;
	/** @deprecated Renamed to `streamId`, which takes the stream's ID rather than its name. */
	name?: never;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

export interface K2BindingOptions {
	/**
	 * The ID of the K2 stream to write to
	 */
	id: string;
	/** @deprecated Renamed to `id`. */
	stream?: never;
	/** Always uses the real stream in development. Set remote to true to suppress the usage warning; false is unsupported. */
	dev?: BindingDevOptions;
}

/** A producer binding to a K2 stream created using the Dashboard or API. */
export interface K2Binding extends K2BindingOptions {
	type: "k2";
}

/** An opaque K2 record with optional application headers. */
export interface K2Record<T extends ArrayBuffer | Uint8Array> {
	content: T;
	headers?: Record<string, string>;
}

/** A complete-batch append outcome. An unsuccessful append may have committed. */
export type K2ProduceResult =
	| { success: true }
	| {
			success: false;
			error: { code: number; message: string; retryable: boolean };
	  };

/** The K2 producer RPC interface. Batches use one byte representation. */
export interface K2Producer {
	/**
	 * Atomically appends a batch of opaque records to the stream.
	 * @param records - A batch containing either all ArrayBuffers or all Uint8Arrays.
	 * @returns The append outcome; retry only when explicitly marked retryable.
	 * @throws RPC transport failures may reject with an unknown append outcome.
	 */
	send(
		records: K2Record<ArrayBuffer>[] | K2Record<Uint8Array>[]
	): Promise<K2ProduceResult>;
}

/** Binding to a Cloudflare Pipeline. */
export interface PipelineBinding extends PipelineBindingOptions {
	type: "pipeline";
}

/** Binding to a Cloudflare Pipeline. */
export interface TypedPipelineBinding<
	TRecord extends PipelineRecord = PipelineRecord,
> extends PipelineBinding {
	/** @internal Carries type parameters for inference */
	__typeParams: [TRecord];
}

export interface QueueBindingOptions {
	/** The name of this Queue. */
	name?: string;
	/** The number of seconds to wait before delivering a message. */
	deliveryDelay?: number;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Producer binding to a Cloudflare Queue.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#queues
 */
export interface QueueBinding extends QueueBindingOptions {
	type: "queue";
}

/**
 * Producer binding to a Cloudflare Queue.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#queues
 */
export interface TypedQueueBinding<TBody = unknown> extends QueueBinding {
	/** @internal Carries type parameters for inference */
	__typeParams: [TBody];
}

export interface R2BindingOptions {
	/** The name of this R2 bucket at the edge. */
	name?: string;
	/** The jurisdiction that the bucket exists in. Default if not present. */
	jurisdiction?: string;
	/** Settings that only apply to local development. */
	dev?: BindingDevOptions & {
		/** EXPERIMENTAL: credentials for the local S3-compatible endpoint. */
		experimentalS3Credentials?: {
			accessKeyId: string;
			secretAccessKey: string;
		};
	};
}

/**
 * Binding to an R2 bucket.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#r2-buckets
 */
export interface R2Binding extends R2BindingOptions {
	type: "r2";
}

export interface RateLimitBindingOptions {
	/** The namespace ID for this rate limiter. */
	namespace: string;
	/** Simple rate limiting configuration. */
	simple: {
		/** The maximum number of requests allowed in the time period. */
		limit: number;
		/** The time period in seconds (10 for ten seconds, 60 for one minute). */
		period: 10 | 60;
	};
}

/** Binding to a rate limiter. */
export interface RateLimitBinding extends RateLimitBindingOptions {
	type: "rate-limit";
}

/**
 * Declares a secret that is required by your Worker, exposed on `env` under
 * the binding name.
 *
 * When defined, this binding:
 * - Replaces .dev.vars/.env/process.env inference for type generation
 * - Enables local dev validation with warnings for missing secrets
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#secrets-configuration-property
 */
export interface SecretBinding {
	type: "secret";
}

export interface SecretsStoreSecretBindingOptions {
	/** ID of the secret store. */
	storeId: string;
	/** Name of the secret. */
	secretName: string;
}

/** Binding to a Secrets Store secret. */
export interface SecretsStoreSecretBinding extends SecretsStoreSecretBindingOptions {
	type: "secrets-store-secret";
}

type SendEmailDestinationOptions =
	| {
			/** If this binding should be restricted to a specific verified address. */
			destinationAddress: string;
			allowedDestinationAddresses?: never;
	  }
	| {
			destinationAddress?: never;
			/** If this binding should be restricted to a set of verified addresses. */
			allowedDestinationAddresses: string[];
	  }
	| {
			destinationAddress?: never;
			allowedDestinationAddresses?: never;
	  };

export type SendEmailBindingOptions = SendEmailDestinationOptions & {
	/** If this binding should be restricted to a set of sender addresses. */
	allowedSenderAddresses?: string[];
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
};

/**
 * Binding for sending email from inside the Worker.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#email-bindings
 */
export type SendEmailBinding = SendEmailBindingOptions & {
	type: "send-email";
};

export interface StreamBindingOptions {
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/** Binding to Cloudflare Stream. */
export interface StreamBinding extends StreamBindingOptions {
	type: "stream";
}

/**
 * Inline string value made available to the Worker on `env` under the
 * binding name.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#environment-variables
 */
export interface TextBinding<T extends string = string> {
	type: "text";
	/** The string value made available to the Worker. */
	value: T;
}

interface UnsafeBindingOptions {
	/** Local-dev plugin configuration for this unsafe binding. */
	dev?: {
		/** The plugin package that provides the binding's local-dev implementation. */
		plugin: {
			package: string;
			name: string;
		};
		/** Plugin-specific options. */
		options?: Record<string, unknown>;
	};
	[key: string]: unknown;
}

/**
 * Escape-hatch binding for runtime features that aren't directly supported
 * by this configuration. Included in the Worker's upload metadata without
 * changes.
 */
export interface UnsafeBinding extends UnsafeBindingOptions {
	type: `unsafe:${string}`;
}

export interface VectorizeBindingOptions {
	/** The name of the Vectorize index. */
	name: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Binding to a Vectorize index.
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#vectorize-indexes
 */
export interface VectorizeBinding extends VectorizeBindingOptions {
	type: "vectorize";
}

/** Binding to the Worker version's metadata. */
export interface VersionMetadataBinding {
	type: "version-metadata";
}

export type VpcNetworkBindingOptions =
	| {
			/** The tunnel ID of the Cloudflare Tunnel to route traffic through. Mutually exclusive with `networkId`. */
			tunnelId: string;
			networkId?: never;
			/** Options that only apply during local development. */
			dev?: BindingDevOptions;
	  }
	| {
			tunnelId?: never;
			/** The network ID to route traffic through. Mutually exclusive with `tunnelId`. */
			networkId: string;
			/** Options that only apply during local development. */
			dev?: BindingDevOptions;
	  };

/** Binding to a VPC network. */
export type VpcNetworkBinding = VpcNetworkBindingOptions & {
	type: "vpc-network";
};

export interface VpcServiceBindingOptions {
	/** The service ID of the VPC connectivity service. */
	id: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/** Binding to a VPC service. */
export interface VpcServiceBinding extends VpcServiceBindingOptions {
	type: "vpc-service";
}

export interface OidcTokenBindingOptions {
	/** The `aud` claim of every token the binding issues: 1 to 2048 printable ASCII characters, with no whitespace. */
	audience: string;
	/** The JWS algorithm that signs the tokens. Defaults to ES256; use RS256 for verifiers that only accept RS256. */
	alg?: "ES256" | "RS256";
}

/** Binding that issues short-lived OpenID Connect tokens for the Worker's identity, for one audience. */
export interface OidcTokenBinding extends OidcTokenBindingOptions {
	type: "oidc-token";
}

export interface WorkerBindingOptions<
	TWorker extends WorkerReference = WorkerReference,
	TExportName extends WorkerEntrypointExportName<TWorker> | undefined =
		| WorkerEntrypointExportName<TWorker>
		| undefined,
> {
	/** The name or config of the bound Worker. */
	worker: TWorker;
	/** The named export to bind to (defaults to the default export). */
	exportName?: TExportName;
	/** Optional properties that will be made available to the service via `ctx.props`. */
	props?: Record<string, unknown>;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * Service binding (Worker-to-Worker). `worker` is the name or config of the
 * bound Worker; `exportName` selects a named `WorkerEntrypoint` export
 * (defaults to the default export).
 *
 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#service-bindings
 */
export interface WorkerBinding<
	TWorker extends WorkerReference = WorkerReference,
	TExportName extends WorkerEntrypointExportName<TWorker> | undefined =
		| WorkerEntrypointExportName<TWorker>
		| undefined,
> extends WorkerBindingOptions<TWorker, TExportName> {
	type: "worker";
}

/** Binding to a Worker Loader. */
export interface WorkerLoaderBinding {
	type: "worker-loader";
}

export interface WorkflowBindingOptions<
	TWorker extends WorkerReference = WorkerReference,
	TExportName extends WorkflowExportName<TWorker> = WorkflowExportName<TWorker>,
> {
	/** The name of the Workflow. */
	name: string;
	/** The name or config of the Worker that defines the Workflow. */
	worker: TWorker;
	/** The exported class name of the Workflow. */
	exportName: TExportName;
}

/**
 * Binding to a Workflow. `name` identifies the Workflow, `worker` is the name
 * or config of the Worker that defines it, and `exportName` is the exported
 * `WorkflowEntrypoint` class name.
 */
export interface WorkflowBinding<
	TWorker extends WorkerReference = WorkerReference,
	TExportName extends WorkflowExportName<TWorker> = WorkflowExportName<TWorker>,
> extends WorkflowBindingOptions<TWorker, TExportName> {
	type: "workflow";
}

// ═══════════════════════════════════════════════════════════════════════════
// BINDINGS API
// ═══════════════════════════════════════════════════════════════════════════

export interface Bindings {
	/**
	 * Agent Memory namespace binding. Each binding is scoped to a namespace and
	 * allows agents to persist and recall memory.
	 */
	agentMemory(options: AgentMemoryBindingOptions): AgentMemoryBinding;
	/**
	 * Binding to the Workers AI project.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#workers-ai
	 */
	ai<TAiModelList extends AiModelListType = AiModels>(
		options?: AiBindingOptions
	): TypedAiBinding<TAiModelList>;
	/**
	 * AI Search instance binding. Each binding is bound directly to a single
	 * pre-existing instance within the "default" namespace.
	 */
	aiSearch(options: AiSearchBindingOptions): AiSearchBinding;
	/**
	 * AI Search namespace binding. Each binding is scoped to a namespace and
	 * allows dynamic instance CRUD within it.
	 */
	aiSearchNamespace(
		options: AiSearchNamespaceBindingOptions
	): AiSearchNamespaceBinding;
	/**
	 * Binding to an Analytics Engine dataset.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#analytics-engine-datasets
	 */
	analyticsEngineDataset(
		options?: AnalyticsEngineDatasetBindingOptions
	): AnalyticsEngineDatasetBinding;
	/**
	 * Binding to an Artifacts instance. Artifacts provides git-compatible file
	 * storage on Cloudflare Workers.
	 */
	artifacts(options: ArtifactsBindingOptions): ArtifactsBinding;
	/**
	 * Binding to the Worker's static assets.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#assets
	 */
	assets(): AssetsBinding;
	/**
	 * Binding to a headless browser usable from the Worker.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#browser-rendering
	 */
	browser(options?: BrowserBindingOptions): BrowserBinding;
	/**
	 * Binding to Analytics SQL.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#analytics-sql
	 */
	analyticsSql(options?: AnalyticsSqlBindingOptions): AnalyticsSqlBinding;
	/**
	 * Binding to a D1 database.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#d1-databases
	 */
	d1(options?: D1BindingOptions): D1Binding;
	/**
	 * Binding to a Workers for Platforms dispatch namespace.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#dispatch-namespace-bindings-workers-for-platforms
	 */
	dispatchNamespace(
		options?: DispatchNamespaceBindingOptions
	): DispatchNamespaceBinding;
	/**
	 * Binding to a Durable Object class. `worker` is the name or config of the
	 * Worker that defines the class; `exportName` is the exported class name.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#durable-objects
	 */
	durableObject<
		TWorker extends WorkerReference,
		TExportName extends DurableObjectExportName<TWorker>,
	>(
		options: DurableObjectBindingOptions<TWorker, TExportName>
	): DurableObjectBinding<TWorker, TExportName>;
	/** Binding to a Flagship feature-flag service. */
	flagship(options?: FlagshipBindingOptions): FlagshipBinding;
	/** Binding to a RealtimeKit app. */
	realtimeKit(options: RealtimeKitBindingOptions): RealtimeKitBinding;
	/**
	 * Binding to a Hyperdrive configuration.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#hyperdrive
	 */
	hyperdrive(options: HyperdriveBindingOptions): HyperdriveBinding;
	/**
	 * Binding to Cloudflare Images.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#images
	 */
	images(options?: ImagesBindingOptions): ImagesBinding;
	/**
	 * Inline JSON value made available to the Worker on `env` under the
	 * binding name.
	 */
	json<T extends Json>(value: T): JsonBinding<T>;
	/**
	 * Binding to a Workers KV namespace.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#kv-namespaces
	 */
	kv<TKey extends string = string>(
		options?: KvBindingOptions
	): TypedKvBinding<TKey>;
	/** Binding for forwarding logs to logfwdr. */
	logfwdr(options: LogfwdrBindingOptions): LogfwdrBinding;
	/** Binding to Cloudflare Media Transformations. */
	media(options?: MediaBindingOptions): MediaBinding;
	/** Binding that sends OpenTelemetry (OTLP) traces from the Worker to Workers Observability. */
	otlp(options?: OtlpBindingOptions): OtlpBinding;
	/**
	 * Binding to an uploaded mTLS certificate.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#mtls-certificates
	 */
	mtlsCertificate(
		options: MtlsCertificateBindingOptions
	): MtlsCertificateBinding;
	/** Binding to a Cloudflare Pipeline. */
	pipeline<TRecord extends PipelineRecord = PipelineRecord>(
		options: PipelineBindingOptions
	): TypedPipelineBinding<TRecord>;
	/** A producer binding to a K2 stream created using the Dashboard or API. */
	k2(options: K2BindingOptions): K2Binding;
	/** Binding that issues short-lived OpenID Connect tokens for the Worker's identity, for one audience. */
	oidcToken(options: OidcTokenBindingOptions): OidcTokenBinding;
	/**
	 * Producer binding to a Cloudflare Queue.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#queues
	 */
	queue<TBody = unknown>(
		options?: QueueBindingOptions
	): TypedQueueBinding<TBody>;
	/**
	 * Binding to an R2 bucket.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#r2-buckets
	 */
	r2(options?: R2BindingOptions): R2Binding;
	/** Binding to a rate limiter. */
	rateLimit(options: RateLimitBindingOptions): RateLimitBinding;
	/**
	 * Declares a secret that is required by your Worker, exposed on `env` under
	 * the binding name.
	 *
	 * When defined, this binding:
	 * - Replaces .dev.vars/.env/process.env inference for type generation
	 * - Enables local dev validation with warnings for missing secrets
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#secrets-configuration-property
	 */
	secret(): SecretBinding;
	/** Binding to a Secrets Store secret. */
	secretsStoreSecret(
		options: SecretsStoreSecretBindingOptions
	): SecretsStoreSecretBinding;
	/**
	 * Binding for sending email from inside the Worker.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#email-bindings
	 */
	sendEmail(options?: SendEmailBindingOptions): SendEmailBinding;
	/** Binding to Cloudflare Stream. */
	stream(options?: StreamBindingOptions): StreamBinding;
	/**
	 * Inline string value made available to the Worker on `env` under the
	 * binding name.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#environment-variables
	 */
	text<T extends string>(value: T): TextBinding<T>;
	/**
	 * Binding to a Vectorize index.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#vectorize-indexes
	 */
	vectorize(options: VectorizeBindingOptions): VectorizeBinding;
	/** Binding to the Worker version's metadata. */
	versionMetadata(): VersionMetadataBinding;
	/** Binding to a VPC network. */
	vpcNetwork(options: VpcNetworkBindingOptions): VpcNetworkBinding;
	/** Binding to a VPC service. */
	vpcService(options: VpcServiceBindingOptions): VpcServiceBinding;
	/**
	 * Service binding (Worker-to-Worker). `worker` is the name or config of the
	 * bound Worker; `exportName` selects a named `WorkerEntrypoint` export
	 * (defaults to the default export).
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#service-bindings
	 */
	worker<
		TWorker extends WorkerReference,
		TExportName extends WorkerEntrypointExportName<TWorker> | undefined =
			undefined,
	>(
		options: WorkerBindingOptions<TWorker, TExportName>
	): WorkerBinding<TWorker, NoInfer<TExportName>>;
	/** Binding to a Worker Loader. */
	workerLoader(): WorkerLoaderBinding;
	/**
	 * Create a Workflow binding.
	 * `worker` may be a Worker config reference or a Worker name.
	 * `exportName` must be a valid `WorkflowEntrypoint` export for the given Worker.
	 */
	workflow<
		TWorker extends WorkerReference,
		TExportName extends WorkflowExportName<TWorker>,
	>(
		options: WorkflowBindingOptions<TWorker, TExportName>
	): WorkflowBinding<TWorker, NoInfer<TExportName>>;
}

export const bindings = {
	agentMemory: (options) => ({ type: "agent-memory", ...options }),
	ai: (options) => ({ type: "ai", ...options }),
	aiSearch: (options) => ({ type: "ai-search", ...options }),
	aiSearchNamespace: (options) => ({
		type: "ai-search-namespace",
		...options,
	}),
	analyticsEngineDataset: (options) => ({
		type: "analytics-engine-dataset",
		...options,
	}),
	artifacts: (options) => ({ type: "artifacts", ...options }),
	assets: () => ({ type: "assets" }),
	browser: (options) => ({ type: "browser", ...options }),
	analyticsSql: (options) => ({ type: "analytics-sql", ...options }),
	d1: (options) => ({ type: "d1", ...options }),
	dispatchNamespace: (options) => ({
		type: "dispatch-namespace",
		...options,
	}),
	durableObject: (options) => ({ type: "durable-object", ...options }),
	flagship: (options) => ({ type: "flagship", ...options }),
	realtimeKit: (options) => ({ type: "realtime-kit", ...options }),
	hyperdrive: (options) => ({ type: "hyperdrive", ...options }),
	images: (options) => ({ type: "images", ...options }),
	json: (value) => ({ type: "json", value }),
	kv: (options) => ({ type: "kv", ...options }),
	logfwdr: (options) => ({ type: "logfwdr", ...options }),
	media: (options) => ({ type: "media", ...options }),
	otlp: (options) => ({ type: "otlp", ...options }),
	mtlsCertificate: (options) => ({ type: "mtls-certificate", ...options }),
	pipeline: (options) => ({ type: "pipeline", ...options }),
	k2: (options) => ({ type: "k2", ...options }),
	oidcToken: (options) => ({ type: "oidc-token", ...options }),
	queue: (options) => ({ type: "queue", ...options }),
	rateLimit: (options) => ({ type: "rate-limit", ...options }),
	r2: (options) => ({ type: "r2", ...options }),
	secret: () => ({ type: "secret" }),
	secretsStoreSecret: (options) => ({
		type: "secrets-store-secret",
		...options,
	}),
	sendEmail: (options) => ({ type: "send-email", ...options }),
	stream: (options) => ({ type: "stream", ...options }),
	text: (value) => ({ type: "text", value }),
	vectorize: (options) => ({ type: "vectorize", ...options }),
	versionMetadata: () => ({ type: "version-metadata" }),
	vpcService: (options) => ({ type: "vpc-service", ...options }),
	vpcNetwork: (options) => ({ type: "vpc-network", ...options }),
	worker: (options) => ({ type: "worker", ...options }),
	workerLoader: () => ({ type: "worker-loader" }),
	workflow: (options) => ({ type: "workflow", ...options }),
} as Bindings;
