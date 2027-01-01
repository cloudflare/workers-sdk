import type { WorkerReference } from "./definition";
import type {
	InferDurableNamespaces,
	InferExportsByType,
	InferWorkerEntrypointExports,
	UnwrapConfig,
} from "./inference";
import type { Json } from "./utils";
import type { PipelineRecord } from "cloudflare:pipelines";

// ═══════════════════════════════════════════════════════════════════════════
// BINDING TYPES
// ═══════════════════════════════════════════════════════════════════════════

/** Options that control a binding during local development. */
export interface BindingDevOptions {
	/**
	 * Whether the binding connects to the remote resource instead of a local
	 * simulation. Refer to
	 * [Remote bindings](https://developers.cloudflare.com/workers/local-development/#remote-bindings).
	 */
	remote?: boolean;
}

export interface AgentMemoryBindingOptions {
	/**
	 * The name of the namespace, which must exist when the Worker is deployed.
	 */
	namespace: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to an
 * [Agent Memory](https://developers.cloudflare.com/agent-memory/api/workers-api/)
 * namespace, which agents use to persist and recall memory.
 */
export interface AgentMemoryBinding extends AgentMemoryBindingOptions {
	type: "agent-memory";
}

export interface AiBindingOptions {
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to
 * [Workers AI](https://developers.cloudflare.com/workers-ai/configuration/bindings/).
 */
export interface AiBinding extends AiBindingOptions {
	type: "ai";
}

/**
 * A binding to
 * [Workers AI](https://developers.cloudflare.com/workers-ai/configuration/bindings/).
 */
export interface TypedAiBinding<
	TAiModelList extends AiModelListType = AiModels,
> extends AiBinding {
	/** @internal Carries type parameters for inference */
	__typeParams: [TAiModelList];
}

export interface AiSearchBindingOptions {
	/** The name of the instance, which must exist when the Worker is deployed. */
	name: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to an
 * [AI Search](https://developers.cloudflare.com/ai-search/api/search/workers-binding/)
 * instance in the `"default"` namespace.
 */
export interface AiSearchBinding extends AiSearchBindingOptions {
	type: "ai-search";
}

export interface AiSearchNamespaceBindingOptions {
	/**
	 * The name of the namespace, which must exist when the Worker is deployed.
	 */
	namespace: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to an
 * [AI Search namespace](https://developers.cloudflare.com/ai-search/api/namespaces/workers-binding/),
 * which can create and manage the instances in it.
 */
export interface AiSearchNamespaceBinding extends AiSearchNamespaceBindingOptions {
	type: "ai-search-namespace";
}

export interface AnalyticsEngineDatasetBindingOptions {
	/** The name of the dataset to write to. */
	name?: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to an
 * [Analytics Engine](https://developers.cloudflare.com/analytics/analytics-engine/)
 * dataset.
 */
export interface AnalyticsEngineDatasetBinding extends AnalyticsEngineDatasetBindingOptions {
	type: "analytics-engine-dataset";
}

export interface ArtifactsBindingOptions {
	/** The name of the namespace. */
	namespace: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to an
 * [Artifacts](https://developers.cloudflare.com/artifacts/api/workers-binding/)
 * namespace, which provides Git-compatible file storage.
 */
export interface ArtifactsBinding extends ArtifactsBindingOptions {
	type: "artifacts";
}

/**
 * A binding to the Worker's
 * [static assets](https://developers.cloudflare.com/workers/static-assets/binding/).
 */
export interface AssetsBinding {
	type: "assets";
}

export interface BrowserBindingOptions {
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to a headless browser in
 * [Browser Run](https://developers.cloudflare.com/browser-run/reference/browser-binding-api/).
 */
export interface BrowserBinding extends BrowserBindingOptions {
	type: "browser";
}

export interface AnalyticsSqlBindingOptions {
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to
 * [Analytics SQL](https://developers.cloudflare.com/workers/runtime-apis/bindings/analytics-sql/)
 * for querying analytics datasets.
 */
export interface AnalyticsSqlBinding extends AnalyticsSqlBindingOptions {
	type: "analytics-sql";
}

export interface D1BindingOptions {
	/** The ID of the database. */
	id?: string;
	/** The name of the database. */
	name?: string;
	/**
	 * The jurisdiction that an automatically provisioned database is created in.
	 */
	jurisdiction?: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to a
 * [D1 database](https://developers.cloudflare.com/d1/worker-api/).
 */
export interface D1Binding extends D1BindingOptions {
	type: "d1";
}

export interface DispatchNamespaceBindingOptions {
	/** The name of the dispatch namespace. */
	namespace?: string;
	/**
	 * The [outbound Worker](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/outbound-workers/)
	 * that handles outbound requests from Workers in the namespace.
	 */
	outbound?: {
		/** The name of the outbound Worker. */
		worker: string;
		/**
		 * The names of parameters that the dispatch Worker can send to the outbound
		 * Worker.
		 */
		parameters?: string[];
	};
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to a
 * [Workers for Platforms](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/dynamic-dispatch/)
 * dispatch namespace.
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
	/**
	 * The name or definition of the Worker that exports the class. Pass the
	 * definition for typed bindings. For this Worker's own exports, use
	 * `ctx.exports` instead.
	 */
	worker: TWorker;
	/** The exported class name of the Durable Object. */
	exportName: TExportName;
}

/**
 * A binding to a
 * [Durable Object](https://developers.cloudflare.com/durable-objects/api/)
 * class.
 */
export interface DurableObjectBinding<
	TWorker extends WorkerReference = WorkerReference,
	TExportName extends DurableObjectExportName<TWorker> =
		DurableObjectExportName<TWorker>,
> extends DurableObjectBindingOptions<TWorker, TExportName> {
	type: "durable-object";
}

export interface FlagshipBindingOptions {
	/** The ID of the Flagship app. */
	id?: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to a
 * [Flagship](https://developers.cloudflare.com/flagship/binding/) app for
 * evaluating feature flags.
 */
export interface FlagshipBinding extends FlagshipBindingOptions {
	type: "flagship";
}

export interface RealtimeKitBindingOptions {
	/** The ID of the RealtimeKit app. */
	id: string;
	/**
	 * Options that only apply during local development. RealtimeKit has no local
	 * simulator, so set `remote` to `true` to use the remote app.
	 */
	dev?: BindingDevOptions;
}

/**
 * A binding to a
 * [RealtimeKit](https://developers.cloudflare.com/realtime/realtimekit/) app.
 */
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
 * A binding to a [Hyperdrive](https://developers.cloudflare.com/hyperdrive/)
 * configuration.
 */
export interface HyperdriveBinding extends HyperdriveBindingOptions {
	type: "hyperdrive";
}

export interface ImagesBindingOptions {
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to
 * [Cloudflare Images](https://developers.cloudflare.com/images/optimization/binding/).
 */
export interface ImagesBinding extends ImagesBindingOptions {
	type: "images";
}

/**
 * A JSON
 * [environment variable](https://developers.cloudflare.com/workers/configuration/environment-variables/).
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
 * A binding to a [Workers KV](https://developers.cloudflare.com/kv/api/)
 * namespace.
 */
export interface KvBinding extends KvBindingOptions {
	type: "kv";
}

/**
 * A binding to a [Workers KV](https://developers.cloudflare.com/kv/api/)
 * namespace.
 */
export interface TypedKvBinding<
	TKey extends string = string,
> extends KvBinding {
	/** @internal Carries type parameters for inference */
	__typeParams: [TKey];
}

export interface LogfwdrBindingOptions {
	/** The destination to forward logs to. */
	destination: string;
}

/** A binding that forwards logs to logfwdr. */
export interface LogfwdrBinding extends LogfwdrBindingOptions {
	type: "logfwdr";
}

export interface MediaBindingOptions {
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to
 * [Media Transformations](https://developers.cloudflare.com/stream/transform-videos/bindings/).
 */
export interface MediaBinding extends MediaBindingOptions {
	type: "media";
}

export interface OtlpBindingOptions {
	/** OTLP has no local simulator. Set remote to true to send traces to Observability during development. */
	dev?: BindingDevOptions;
}

/** Binding that sends OpenTelemetry (OTLP) traces from the Worker to Observability. */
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
	/** The ID of the uploaded certificate. */
	id: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to an uploaded
 * [mTLS certificate](https://developers.cloudflare.com/workers/runtime-apis/bindings/mtls/).
 */
export interface MtlsCertificateBinding extends MtlsCertificateBindingOptions {
	type: "mtls-certificate";
}

export interface PipelineBindingOptions {
	/** The ID of the stream to write to. */
	streamId: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

export interface K2BindingOptions {
	/** The ID of the stream to write to. */
	id: string;
	/**
	 * Options that only apply during local development. The binding always uses
	 * the remote stream, so set `remote` to `true` to suppress the warning.
	 * `false` is not supported.
	 */
	dev?: BindingDevOptions;
}

/**
 * A producer binding to a
 * [K2](https://developers.cloudflare.com/k2/features/produce/#produce-from-a-worker)
 * stream.
 */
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

/**
 * A binding that writes to a
 * [Pipelines stream](https://developers.cloudflare.com/basin-pipelines/streams/writing-to-streams/).
 */
export interface PipelineBinding extends PipelineBindingOptions {
	type: "pipeline";
}

/**
 * A binding that writes to a
 * [Pipelines stream](https://developers.cloudflare.com/basin-pipelines/streams/writing-to-streams/).
 */
export interface TypedPipelineBinding<
	TRecord extends PipelineRecord = PipelineRecord,
> extends PipelineBinding {
	/** @internal Carries type parameters for inference */
	__typeParams: [TRecord];
}

export interface QueueBindingOptions {
	/** The name of the queue. */
	name?: string;
	/** The number of seconds to wait before delivering a message. */
	deliveryDelay?: number;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A producer binding to a
 * [queue](https://developers.cloudflare.com/queues/configuration/javascript-apis/).
 */
export interface QueueBinding extends QueueBindingOptions {
	type: "queue";
}

/**
 * A producer binding to a
 * [queue](https://developers.cloudflare.com/queues/configuration/javascript-apis/).
 */
export interface TypedQueueBinding<TBody = unknown> extends QueueBinding {
	/** @internal Carries type parameters for inference */
	__typeParams: [TBody];
}

export interface R2BindingOptions {
	/** The name of the bucket. */
	name?: string;
	/** The jurisdiction that the bucket is in. */
	jurisdiction?: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions & {
		/**
		 * Credentials for the local S3-compatible endpoint. This option is
		 * experimental.
		 */
		experimentalS3Credentials?: {
			/** The access key ID. */
			accessKeyId: string;
			/** The secret access key. */
			secretAccessKey: string;
		};
	};
}

/**
 * A binding to an
 * [R2 bucket](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/).
 */
export interface R2Binding extends R2BindingOptions {
	type: "r2";
}

export interface RateLimitBindingOptions {
	/** The ID of the rate limiting namespace. */
	namespace: string;
	/** The rate limit to apply. */
	simple: {
		/** The maximum number of requests allowed in the time period. */
		limit: number;
		/** The length of the period, in seconds. */
		period: 10 | 60;
	};
	/**
	 * `"global"` counts requests across all Cloudflare locations.
	 * When omitted, requests are counted per location.
	 */
	scope?: "global";
}

/**
 * A binding to a
 * [rate limiter](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/).
 */
export interface RateLimitBinding extends RateLimitBindingOptions {
	type: "rate-limit";
}

/**
 * A [secret](https://developers.cloudflare.com/workers/configuration/secrets/)
 * that the Worker requires. Secret values are set outside the config.
 */
export interface SecretBinding {
	type: "secret";
}

export interface SecretsStoreSecretBindingOptions {
	/** The ID of the Secrets Store. */
	storeId: string;
	/** The name of the secret. */
	secretName: string;
}

/**
 * A binding to a
 * [Secrets Store](https://developers.cloudflare.com/secrets-store/integrations/workers/)
 * secret.
 */
export interface SecretsStoreSecretBinding extends SecretsStoreSecretBindingOptions {
	type: "secrets-store-secret";
}

type SendEmailDestinationOptions =
	| {
			/** The only verified address that the binding can send email to. */
			destinationAddress: string;
			allowedDestinationAddresses?: never;
	  }
	| {
			destinationAddress?: never;
			/** The only verified addresses that the binding can send email to. */
			allowedDestinationAddresses: string[];
	  }
	| {
			destinationAddress?: never;
			allowedDestinationAddresses?: never;
	  };

export type SendEmailBindingOptions = SendEmailDestinationOptions & {
	/** The only addresses that the binding can send email from. */
	allowedSenderAddresses?: string[];
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
};

/**
 * A binding for
 * [sending email](https://developers.cloudflare.com/email-service/configuration/send-bindings/)
 * from the Worker.
 */
export type SendEmailBinding = SendEmailBindingOptions & {
	type: "send-email";
};

export interface StreamBindingOptions {
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to
 * [Cloudflare Stream](https://developers.cloudflare.com/stream/manage-video-library/bindings/).
 */
export interface StreamBinding extends StreamBindingOptions {
	type: "stream";
}

/**
 * A text
 * [environment variable](https://developers.cloudflare.com/workers/configuration/environment-variables/).
 */
export interface TextBinding<T extends string = string> {
	type: "text";
	/** The string value made available to the Worker. */
	value: T;
}

interface UnsafeBindingOptions {
	/** Options that only apply during local development. */
	dev?: {
		/** The plugin that provides the binding during local development. */
		plugin: {
			/** The name of the plugin's package. */
			package: string;
			/** The name of the plugin. */
			name: string;
		};
		/** Options passed to the plugin. */
		options?: Record<string, unknown>;
	};
	[key: string]: unknown;
}

/**
 * A binding that this config does not model, passed through without validation.
 */
export interface UnsafeBinding extends UnsafeBindingOptions {
	type: `unsafe:${string}`;
}

export interface VectorizeBindingOptions {
	/** The name of the index. */
	name: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to a
 * [Vectorize](https://developers.cloudflare.com/vectorize/reference/client-api/)
 * index.
 */
export interface VectorizeBinding extends VectorizeBindingOptions {
	type: "vectorize";
}

/**
 * A binding to the Worker version's
 * [metadata](https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/).
 */
export interface VersionMetadataBinding {
	type: "version-metadata";
}

export type VpcNetworkBindingOptions =
	| {
			/**
			 * The ID of the Cloudflare Tunnel to route traffic through. Mutually
			 * exclusive with `networkId`.
			 */
			tunnelId: string;
			networkId?: never;
			/** Options that only apply during local development. */
			dev?: BindingDevOptions;
	  }
	| {
			tunnelId?: never;
			/**
			 * The ID of the network to route traffic through. Mutually exclusive with
			 * `tunnelId`.
			 */
			networkId: string;
			/** Options that only apply during local development. */
			dev?: BindingDevOptions;
	  };

/**
 * A binding to a
 * [VPC network](https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/).
 */
export type VpcNetworkBinding = VpcNetworkBindingOptions & {
	type: "vpc-network";
};

export interface VpcServiceBindingOptions {
	/** The ID of the VPC service. */
	id: string;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to a
 * [VPC service](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/).
 */
export interface VpcServiceBinding extends VpcServiceBindingOptions {
	type: "vpc-service";
}

export interface OidcTokenBindingOptions {
	/**
	 * The audience (`aud` claim) of the tokens that the binding issues. It must
	 * be 1 to 2048 printable ASCII characters, with no whitespace.
	 */
	audience: string;
	/**
	 * The JWS algorithm that signs the tokens. Use `"RS256"` for verifiers that
	 * only accept RS256.
	 *
	 * @default "ES256"
	 */
	alg?: "ES256" | "RS256";
	/**
	 * Options that only apply during local development. There's no local signer:
	 * with `remote: true`, the binding signs real tokens through a remote dev
	 * session of the deployed Worker, with the subject `worker:<script tag>:dev`.
	 */
	dev?: BindingDevOptions;
}

/**
 * A binding that issues short-lived OpenID Connect tokens for the Worker's
 * identity.
 */
export interface OidcTokenBinding extends OidcTokenBindingOptions {
	type: "oidc-token";
}

/** The options of each `federatedCredential` provider, keyed by `provider`. */
interface FederatedCredentialProviderOptions {
	aws: {
		/** The IAM role to assume, such as `arn:aws:iam::123456789012:role/orders-worker`. */
		roleArn: string;
		/** The AWS region of the STS endpoint that the role is assumed in, such as `us-east-1`. */
		region: string;
	};
	gcp: {
		/** The workload identity pool provider that trusts the Worker: `projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>`. */
		workloadIdentityProvider: string;
	} & (
		| {
				/** The service account to impersonate. Without it, requests use the federated token directly. */
				serviceAccount?: string;
				/**
				 * The OAuth scopes of the access token.
				 *
				 * @default ["https://www.googleapis.com/auth/cloud-platform"]
				 */
				scopes?: string[];
				subject?: never;
				targetUrl?: never;
		  }
		| {
				/** The service account that acts for `subject` through domain-wide delegation. */
				serviceAccount: string;
				/** The OAuth scopes a Workspace admin authorized for the service account. */
				scopes: string[];
				/** The Google Workspace user to act as through domain-wide delegation. */
				subject: string;
				targetUrl?: never;
		  }
		| {
				/** The service account whose ID token the Cloud Run service gets. */
				serviceAccount: string;
				/** The private Cloud Run service URL to call, such as `https://orders-123456789012.us-central1.run.app`; the binding sends only to it. */
				targetUrl: string;
				scopes?: never;
				subject?: never;
		  }
	);
	anthropic: {
		/** The Anthropic organization's ID, a UUID. */
		organizationId: string;
		/** The federation rule that trusts the Worker, `fdrl_…`. */
		federationRuleId: string;
		/** The service account that the rule targets, `svac_…`. */
		serviceAccountId?: string;
		/** The workspace to use, `wrkspc_…`; required when the rule covers several. */
		workspaceId?: string;
	};
	openai: {
		/** The OpenAI workload identity provider that trusts the Worker. */
		identityProviderId: string;
		/** The OpenAI service account to act as. */
		serviceAccountId: string;
	};
	azure: {
		/** The Microsoft Entra directory (tenant) ID, a GUID. */
		tenantId: string;
		/** The application (client) ID of the app registration or user-assigned managed identity that trusts the Worker, a GUID. */
		clientId: string;
	};
}

/** A provider a `federatedCredential` binding can get credentials from. */
export type FederatedCredentialProvider =
	keyof FederatedCredentialProviderOptions;

export type FederatedCredentialBindingOptions<
	TProvider extends FederatedCredentialProvider = FederatedCredentialProvider,
> = TProvider extends FederatedCredentialProvider
	? {
			/** The provider whose credentials the binding uses, which picks its other options and runtime type. */
			provider: TProvider;
			/**
			 * The `aud` claim of the OIDC token the binding exchanges.
			 *
			 * @default the provider's usual audience
			 */
			audience?: string;
			/**
			 * Options that only apply during local development. There's no local
			 * signer: with `remote: true`, the binding gets real credentials through
			 * a remote dev session of the deployed Worker, by exchanging a token
			 * with the subject `worker:<script tag>:dev`.
			 */
			dev?: BindingDevOptions;
		} & FederatedCredentialProviderOptions[TProvider]
	: never;

/**
 * A binding that sends requests to a provider's API with credentials that the
 * platform gets by exchanging the Worker's OIDC identity; the Worker never
 * holds them.
 */
export type FederatedCredentialBinding<
	TProvider extends FederatedCredentialProvider = FederatedCredentialProvider,
> = FederatedCredentialBindingOptions<TProvider> & {
	type: "federated-credential";
};

export interface WorkerBindingOptions<
	TWorker extends WorkerReference = WorkerReference,
	TExportName extends WorkerEntrypointExportName<TWorker> | undefined =
		| WorkerEntrypointExportName<TWorker>
		| undefined,
> {
	/**
	 * The name or definition of the Worker to bind to. Pass the definition for
	 * typed bindings. For this Worker's own exports, use `ctx.exports` instead.
	 */
	worker: TWorker;
	/** The name of the export to bind to. Defaults to the default export. */
	exportName?: TExportName;
	/** Properties made available to the bound Worker as `ctx.props`. */
	props?: Record<string, unknown>;
	/** Options that only apply during local development. */
	dev?: BindingDevOptions;
}

/**
 * A binding to a
 * [Worker](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/).
 */
export interface WorkerBinding<
	TWorker extends WorkerReference = WorkerReference,
	TExportName extends WorkerEntrypointExportName<TWorker> | undefined =
		| WorkerEntrypointExportName<TWorker>
		| undefined,
> extends WorkerBindingOptions<TWorker, TExportName> {
	type: "worker";
}

/**
 * A binding to a
 * [Worker Loader](https://developers.cloudflare.com/workers/runtime-apis/bindings/worker-loader/).
 */
export interface WorkerLoaderBinding {
	type: "worker-loader";
}

export interface WorkflowBindingOptions<
	TWorker extends WorkerReference = WorkerReference,
	TExportName extends WorkflowExportName<TWorker> = WorkflowExportName<TWorker>,
> {
	/** The name of the Workflow. */
	name: string;
	/**
	 * The name or definition of the Worker that exports the Workflow. Pass the
	 * definition for typed bindings. For this Worker's own exports, use
	 * `ctx.exports` instead.
	 */
	worker: TWorker;
	/** The exported class name of the Workflow. */
	exportName: TExportName;
}

/**
 * A binding to a
 * [Workflow](https://developers.cloudflare.com/workflows/build/workers-api/).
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

/** The methods of the `bindings` builder. */
export interface Bindings {
	/**
	 * A binding to an
	 * [Agent Memory](https://developers.cloudflare.com/agent-memory/api/workers-api/)
	 * namespace, which agents use to persist and recall memory.
	 */
	agentMemory(options: AgentMemoryBindingOptions): AgentMemoryBinding;
	/**
	 * A binding to
	 * [Workers AI](https://developers.cloudflare.com/workers-ai/configuration/bindings/).
	 */
	ai<TAiModelList extends AiModelListType = AiModels>(
		options?: AiBindingOptions
	): TypedAiBinding<TAiModelList>;
	/**
	 * A binding to an
	 * [AI Search](https://developers.cloudflare.com/ai-search/api/search/workers-binding/)
	 * instance in the `"default"` namespace.
	 */
	aiSearch(options: AiSearchBindingOptions): AiSearchBinding;
	/**
	 * A binding to an
	 * [AI Search namespace](https://developers.cloudflare.com/ai-search/api/namespaces/workers-binding/),
	 * which can create and manage the instances in it.
	 */
	aiSearchNamespace(
		options: AiSearchNamespaceBindingOptions
	): AiSearchNamespaceBinding;
	/**
	 * A binding to an
	 * [Analytics Engine](https://developers.cloudflare.com/analytics/analytics-engine/)
	 * dataset.
	 */
	analyticsEngineDataset(
		options?: AnalyticsEngineDatasetBindingOptions
	): AnalyticsEngineDatasetBinding;
	/**
	 * A binding to an
	 * [Artifacts](https://developers.cloudflare.com/artifacts/api/workers-binding/)
	 * namespace, which provides Git-compatible file storage.
	 */
	artifacts(options: ArtifactsBindingOptions): ArtifactsBinding;
	/**
	 * A binding to the Worker's
	 * [static assets](https://developers.cloudflare.com/workers/static-assets/binding/).
	 */
	assets(): AssetsBinding;
	/**
	 * A binding to a headless browser in
	 * [Browser Run](https://developers.cloudflare.com/browser-run/reference/browser-binding-api/).
	 */
	browser(options?: BrowserBindingOptions): BrowserBinding;
	/**
	 * A binding to
	 * [Analytics SQL](https://developers.cloudflare.com/workers/runtime-apis/bindings/analytics-sql/)
	 * for querying analytics datasets.
	 */
	analyticsSql(options?: AnalyticsSqlBindingOptions): AnalyticsSqlBinding;
	/**
	 * A binding to a
	 * [D1 database](https://developers.cloudflare.com/d1/worker-api/).
	 */
	d1(options?: D1BindingOptions): D1Binding;
	/**
	 * A binding to a
	 * [Workers for Platforms](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/dynamic-dispatch/)
	 * dispatch namespace.
	 */
	dispatchNamespace(
		options?: DispatchNamespaceBindingOptions
	): DispatchNamespaceBinding;
	/**
	 * A binding to a
	 * [Durable Object](https://developers.cloudflare.com/durable-objects/api/)
	 * class.
	 */
	durableObject<
		TWorker extends WorkerReference,
		TExportName extends DurableObjectExportName<TWorker>,
	>(
		options: DurableObjectBindingOptions<TWorker, TExportName>
	): DurableObjectBinding<TWorker, NoInfer<TExportName>>;
	/**
	 * A binding that sends requests to a provider's API with credentials that
	 * the platform gets by exchanging the Worker's OIDC identity. `provider`
	 * picks the other options and the runtime type, such as
	 * `AwsCredentialBinding` for `"aws"`.
	 */
	federatedCredential<TProvider extends FederatedCredentialProvider>(
		options: FederatedCredentialBindingOptions<TProvider>
	): FederatedCredentialBinding<TProvider>;
	/**
	 * A binding to a
	 * [Flagship](https://developers.cloudflare.com/flagship/binding/) app for
	 * evaluating feature flags.
	 */
	flagship(options?: FlagshipBindingOptions): FlagshipBinding;
	/**
	 * A binding to a
	 * [RealtimeKit](https://developers.cloudflare.com/realtime/realtimekit/) app.
	 */
	realtimeKit(options: RealtimeKitBindingOptions): RealtimeKitBinding;
	/**
	 * A binding to a [Hyperdrive](https://developers.cloudflare.com/hyperdrive/)
	 * configuration.
	 */
	hyperdrive(options: HyperdriveBindingOptions): HyperdriveBinding;
	/**
	 * A binding to
	 * [Cloudflare Images](https://developers.cloudflare.com/images/optimization/binding/).
	 */
	images(options?: ImagesBindingOptions): ImagesBinding;
	/**
	 * A JSON
	 * [environment variable](https://developers.cloudflare.com/workers/configuration/environment-variables/).
	 */
	json<T extends Json>(value: T): JsonBinding<T>;
	/**
	 * A binding to a [Workers KV](https://developers.cloudflare.com/kv/api/)
	 * namespace.
	 */
	kv<TKey extends string = string>(
		options?: KvBindingOptions
	): TypedKvBinding<TKey>;
	/** A binding that forwards logs to logfwdr. */
	logfwdr(options: LogfwdrBindingOptions): LogfwdrBinding;
	/**
	 * A binding to
	 * [Media Transformations](https://developers.cloudflare.com/stream/transform-videos/bindings/).
	 */
	media(options?: MediaBindingOptions): MediaBinding;
	/** Binding that sends OpenTelemetry (OTLP) traces from the Worker to Observability. */
	otlp(options?: OtlpBindingOptions): OtlpBinding;
	/**
	 * A binding to an uploaded
	 * [mTLS certificate](https://developers.cloudflare.com/workers/runtime-apis/bindings/mtls/).
	 */
	mtlsCertificate(
		options: MtlsCertificateBindingOptions
	): MtlsCertificateBinding;
	/**
	 * A binding that writes to a
	 * [Pipelines stream](https://developers.cloudflare.com/basin-pipelines/streams/writing-to-streams/).
	 */
	pipeline<TRecord extends PipelineRecord = PipelineRecord>(
		options: PipelineBindingOptions
	): TypedPipelineBinding<TRecord>;
	/**
	 * A producer binding to a
	 * [K2](https://developers.cloudflare.com/k2/features/produce/#produce-from-a-worker)
	 * stream.
	 */
	k2(options: K2BindingOptions): K2Binding;
	/**
	 * A binding that issues short-lived OpenID Connect tokens for the Worker's
	 * identity.
	 */
	oidcToken(options: OidcTokenBindingOptions): OidcTokenBinding;
	/**
	 * A producer binding to a
	 * [queue](https://developers.cloudflare.com/queues/configuration/javascript-apis/).
	 */
	queue<TBody = unknown>(
		options?: QueueBindingOptions
	): TypedQueueBinding<TBody>;
	/**
	 * A binding to an
	 * [R2 bucket](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/).
	 */
	r2(options?: R2BindingOptions): R2Binding;
	/**
	 * A binding to a
	 * [rate limiter](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/).
	 */
	rateLimit(options: RateLimitBindingOptions): RateLimitBinding;
	/**
	 * A [secret](https://developers.cloudflare.com/workers/configuration/secrets/)
	 * that the Worker requires. Secret values are set outside the config.
	 */
	secret(): SecretBinding;
	/**
	 * A binding to a
	 * [Secrets Store](https://developers.cloudflare.com/secrets-store/integrations/workers/)
	 * secret.
	 */
	secretsStoreSecret(
		options: SecretsStoreSecretBindingOptions
	): SecretsStoreSecretBinding;
	/**
	 * A binding for
	 * [sending email](https://developers.cloudflare.com/email-service/configuration/send-bindings/)
	 * from the Worker.
	 */
	sendEmail(options?: SendEmailBindingOptions): SendEmailBinding;
	/**
	 * A binding to
	 * [Cloudflare Stream](https://developers.cloudflare.com/stream/manage-video-library/bindings/).
	 */
	stream(options?: StreamBindingOptions): StreamBinding;
	/**
	 * A text
	 * [environment variable](https://developers.cloudflare.com/workers/configuration/environment-variables/).
	 */
	text<T extends string>(value: T): TextBinding<T>;
	/**
	 * A binding to a
	 * [Vectorize](https://developers.cloudflare.com/vectorize/reference/client-api/)
	 * index.
	 */
	vectorize(options: VectorizeBindingOptions): VectorizeBinding;
	/**
	 * A binding to the Worker version's
	 * [metadata](https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/).
	 */
	versionMetadata(): VersionMetadataBinding;
	/**
	 * A binding to a
	 * [VPC network](https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/).
	 */
	vpcNetwork(options: VpcNetworkBindingOptions): VpcNetworkBinding;
	/**
	 * A binding to a
	 * [VPC service](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/).
	 */
	vpcService(options: VpcServiceBindingOptions): VpcServiceBinding;
	/**
	 * A binding to a
	 * [Worker](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/).
	 */
	worker<
		TWorker extends WorkerReference,
		TExportName extends WorkerEntrypointExportName<TWorker> | undefined =
			undefined,
	>(
		options: WorkerBindingOptions<TWorker, TExportName>
	): WorkerBinding<TWorker, NoInfer<TExportName>>;
	/**
	 * A binding to a
	 * [Worker Loader](https://developers.cloudflare.com/workers/runtime-apis/bindings/worker-loader/).
	 */
	workerLoader(): WorkerLoaderBinding;
	/**
	 * A binding to a
	 * [Workflow](https://developers.cloudflare.com/workflows/build/workers-api/).
	 */
	workflow<
		TWorker extends WorkerReference,
		TExportName extends WorkflowExportName<TWorker>,
	>(
		options: WorkflowBindingOptions<TWorker, TExportName>
	): WorkflowBinding<TWorker, NoInfer<TExportName>>;
}

/**
 * The builder for a Worker's `env`. Refer to
 * [Declare bindings](https://developers.cloudflare.com/cf/projects/cloudflare-config/#declare-bindings).
 *
 * @example
 * ```ts
 * import { bindings, defineConfig } from "cf/config";
 * import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
 *
 * export default defineConfig({
 *   worker: {
 *     name: "my-worker",
 *     compatibilityDate: "2026-12-01",
 *     entrypoint,
 *     env: {
 *       API_ORIGIN: bindings.text("https://api.example.com"),
 *       DATABASE: bindings.d1({ name: "my-database" }),
 *       JOBS: bindings.queue({ name: "my-queue" }),
 *       API_KEY: bindings.secret(),
 *     },
 *   },
 * });
 * ```
 */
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
	federatedCredential: (options) => ({
		type: "federated-credential",
		...options,
	}),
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
