/**
 * The hand-authored public configuration type for `@cloudflare/config`.
 *
 * JSDoc on each field is derived from the equivalent field in the Wrangler
 * config types in `packages/workers-utils/src/config/environment.ts`. When
 * editing either file, keep the prose in sync.
 */

import type {
	AgentMemoryBinding,
	AiBinding,
	AiSearchBinding,
	AiSearchNamespaceBinding,
	AnalyticsEngineDatasetBinding,
	AnalyticsSqlBinding,
	ArtifactsBinding,
	AssetsBinding,
	BrowserBinding,
	D1Binding,
	DispatchNamespaceBinding,
	DurableObjectBinding,
	FlagshipBinding,
	HyperdriveBinding,
	ImagesBinding,
	JsonBinding,
	K2Binding,
	KvBinding,
	LogfwdrBinding,
	MediaBinding,
	MtlsCertificateBinding,
	OidcTokenBinding,
	PipelineBinding,
	QueueBinding,
	R2Binding,
	RateLimitBinding,
	RealtimeKitBinding,
	SecretBinding,
	SecretsStoreSecretBinding,
	SendEmailBinding,
	StreamBinding,
	TextBinding,
	UnsafeBinding,
	VectorizeBinding,
	VersionMetadataBinding,
	VpcNetworkBinding,
	VpcServiceBinding,
	WorkerBinding,
	WorkerLoaderBinding,
	WorkflowBinding,
} from "./bindings";
import type { ConfigInput } from "./definition";
import type {
	DurableObjectDeletedExport,
	DurableObjectExpectingTransferExport,
	DurableObjectCreatedExport,
	DurableObjectRenamedExport,
	DurableObjectTransferredExport,
	WorkerEntrypointExport,
	WorkflowExport,
} from "./exports";
import type { WorkerModule } from "./inference";
import type {
	ConnectTrigger,
	EmailTrigger,
	FetchTrigger,
	QueueConsumerTrigger,
	ScheduledTrigger,
} from "./triggers";

/** Traffic served by a custom domain on the parent Worker. */
export interface CustomDomain {
	/** Parent hostname for production and generated Preview subdomains. */
	hostname: string;
	/** Serve production traffic on this hostname. */
	production: boolean;
	/** Serve Previews on subdomains of this hostname. */
	previews: boolean;
}

/** Account-level values shared by the resources in a configuration. */
export interface Settings {
	/**
	 * This is the ID of the account associated with your zone. It can also be
	 * specified through the `CLOUDFLARE_ACCOUNT_ID` environment variable.
	 */
	accountId?: string;
	/**
	 * The compliance boundary in which commands should operate. When omitted,
	 * this can be supplied through `CLOUDFLARE_COMPLIANCE_REGION`.
	 */
	complianceRegion?: "public" | "fedramp-high";
}

/** The authored shape of `cloudflare.config.ts`'s default export. */
export interface CloudflareConfig extends Settings {
	/** The Worker defined by this configuration. */
	worker?: ConfigInput<WorkerConfig>;
	/** Container applications defined by this configuration. */
	containers?: ConfigInput<ContainerConfig>[];
}

/**
 * Union of all binding definitions accepted in `env`.
 */
type Binding =
	| AgentMemoryBinding
	| AiBinding
	| AiSearchBinding
	| AiSearchNamespaceBinding
	| AnalyticsEngineDatasetBinding
	| AnalyticsSqlBinding
	| ArtifactsBinding
	| AssetsBinding
	| BrowserBinding
	| D1Binding
	| DispatchNamespaceBinding
	| DurableObjectBinding
	| FlagshipBinding
	| RealtimeKitBinding
	| HyperdriveBinding
	| ImagesBinding
	| JsonBinding
	| K2Binding
	| KvBinding
	| LogfwdrBinding
	| MediaBinding
	| MtlsCertificateBinding
	| OidcTokenBinding
	| PipelineBinding
	| QueueBinding
	| R2Binding
	| RateLimitBinding
	| SecretBinding
	| SecretsStoreSecretBinding
	| SendEmailBinding
	| StreamBinding
	| TextBinding
	| UnsafeBinding
	| VectorizeBinding
	| VersionMetadataBinding
	| VpcNetworkBinding
	| VpcServiceBinding
	| WorkerBinding
	| WorkerLoaderBinding
	| WorkflowBinding;

/**
 * Union of all trigger definitions accepted in `triggers`.
 */
type Trigger =
	| ConnectTrigger
	| EmailTrigger
	| FetchTrigger
	| QueueConsumerTrigger
	| ScheduledTrigger;

/**
 * Union of all export definitions accepted in `exports`. Worker entries
 * configure WorkerEntrypoint exports. Durable Object entries configure live
 * classes and tombstone lifecycle operations. Workflow entries declare the
 * Workflows defined by the Worker.
 */
type Export =
	| DurableObjectCreatedExport
	| DurableObjectDeletedExport
	| DurableObjectRenamedExport
	| DurableObjectTransferredExport
	| DurableObjectExpectingTransferExport
	| WorkerEntrypointExport
	| WorkflowExport;

/** An image source accepted in an authored Container configuration. */
type ContainerImage =
	| {
			/** The path to a Dockerfile. */
			dockerfile: string;
			/**
			 * Build context of the application.
			 *
			 * @default The directory containing `dockerfile`.
			 */
			buildContext?: string;
			/** Image variables available to the image at build time only. */
			buildVars?: Record<string, string>;
	  }
	| {
			/**
			 * Reference to an existing image.
			 *
			 * For supported registries, refer to
			 * https://developers.cloudflare.com/containers/guides/image-management/#use-pre-built-container-images
			 */
			reference: string;
	  };

/** An image source accepted for a Durable Object-managed Container. */
type DurableObjectContainerImage = ContainerImage & {
	/**
	 * Jurisdictions whose managed registries store this image. A Dockerfile
	 * image is pushed to each jurisdiction's registry, and a `reference` must
	 * already be in it. In the public compliance region, `eu` uses
	 * `eu.registry.cloudflare.com`, `fedramp` uses the FedRAMP Moderate registry,
	 * `frm.registry.cloudflare.com`, and `us` uses `us.registry.cloudflare.com`.
	 * In FedRAMP High, every image already uses that region's registry. Only one
	 * jurisdiction is supported for now. Without `jurisdictions`, the image uses
	 * the default managed registry.
	 */
	jurisdictions?: ["eu" | "fedramp" | "us"];
};

/** Application-wide observability settings shared by all Containers. */
export interface ContainerObservabilityConfig {
	/** Whether observability is enabled. */
	enabled?: boolean;
	logs?: {
		/** Whether log collection is enabled. */
		enabled?: boolean;
	};
}

/** Observability settings for a standard Container application. */
type StandardContainerObservabilityConfig = ContainerObservabilityConfig &
	(
		| {
				/** Percentage of Container instances targeted for observability. */
				targetInstancePercentage?: number;
				targetInstanceCount?: never;
		  }
		| {
				targetInstancePercentage?: never;
				/** Number of Container instances targeted for observability. */
				targetInstanceCount?: number;
		  }
	);

/** Fields shared by all Container application configurations. */
interface BaseContainerConfig {
	/**
	 * Name of the application.
	 *
	 * This is also the identifier used to reference the Container from a Durable
	 * Object's `exports` entry via its `container` field.
	 */
	name: string;

	/**
	 * Passed through without client-side validation or transformation.
	 *
	 * @hidden
	 */
	unsafe?: Record<string, unknown>;

	ssh?: {
		/**
		 * If enabled, users with write access to the Container application can
		 * connect to it over SSH.
		 *
		 * @default true
		 */
		enabled: boolean;
		/**
		 * Port that the SSH service is running on.
		 *
		 * @default 22
		 */
		port?: number;
	};

	/** SSH public keys to put in the Container's authorized_keys file. */
	authorizedKeys?: Array<{ name: string; publicKey: string }>;
}

/** A Container application managed with a standard scheduling policy. */
export interface StandardContainerConfig extends BaseContainerConfig {
	/** Configures observability and optional targeting for Container instances. */
	observability?: StandardContainerObservabilityConfig;

	/** The image to build or deploy. */
	image: ContainerImage;

	/**
	 * Maximum number of application instances.
	 *
	 * @default 20
	 */
	maxInstances?: number;

	/**
	 * The instance type to be used for the Container.
	 * Select from one of the following named instance types:
	 *
	 * - lite: 1/16 vCPU, 256 MiB memory, and 2 GB disk
	 * - basic: 1/4 vCPU, 1 GiB memory, and 4 GB disk
	 * - standard-1: 1/2 vCPU, 4 GiB memory, and 8 GB disk
	 * - standard-2: 1 vCPU, 6 GiB memory, and 12 GB disk
	 * - standard-3: 2 vCPU, 8 GiB memory, and 16 GB disk
	 * - standard-4: 4 vCPU, 12 GiB memory, and 20 GB disk
	 *
	 * Customers on an enterprise plan have the additional option to set custom
	 * limits.
	 *
	 * @default "lite"
	 */
	instanceType?:
		| "basic"
		| "lite"
		| "standard-1"
		| "standard-2"
		| "standard-3"
		| "standard-4"
		| {
				/** @default 0.0625 (1/16 vCPU) */
				vcpu?: number;
				/** @default 256 MiB */
				memoryMib?: number;
				/** @default 2 GB */
				diskMb?: number;
		  };

	/**
	 * The scheduling policy of the application.
	 *
	 * @default "default"
	 */
	schedulingPolicy?: "default" | "regional";

	/** Scheduling constraints for Container placement. */
	constraints?: {
		/** Limit Container placement to specific geographic regions. */
		regions?: Array<
			"ENAM" | "WNAM" | "EEUR" | "WEUR" | "APAC" | "SAM" | "ME" | "OC" | "AFR"
		>;
		/** Restrict Containers to compliance boundaries. */
		jurisdiction?: "eu" | "fedramp" | "us";
	};

	rollout?: {
		/**
		 * How a rollout should be created. It supports the following modes:
		 *
		 * - full-auto: The Container application will be rolled out fully
		 *   automatically.
		 * - none: The Container application will not have a rollout or update.
		 * - full-manual: The Container application will be rolled out by manually
		 *   progressing through the rollout steps.
		 *
		 * @default "full-auto"
		 * @hidden
		 */
		kind?: "full-auto" | "none" | "full-manual";
		/**
		 * Configures what percentage of instances should be updated at each step of
		 * a rollout. You can specify this as a single number or an array of numbers.
		 *
		 * If this is a single number, each step will progress by that percentage.
		 * The options are 5, 10, 20, 25, 50, or 100.
		 *
		 * If this is an array, each step specifies the cumulative rollout progress.
		 * The final step must be 100.
		 *
		 * @default [10, 100]
		 */
		stepPercentage?: number | number[];
		/**
		 * Configures the grace period, in seconds, for active instances before they
		 * are shut down during a rollout.
		 *
		 * @default 0
		 */
		activeGracePeriod?: number;
	};
}

/** A Container application managed by a Durable Object. */
export interface DurableObjectContainerConfig extends BaseContainerConfig {
	schedulingPolicy: "durable-object";
	/**
	 * Configures application-wide observability. Instance targeting is not
	 * supported for Durable Object-managed Containers.
	 */
	observability?: ContainerObservabilityConfig;
	/** Named images that the Durable Object can start. */
	images?: Record<string, DurableObjectContainerImage>;
}

/**
 * Container application configuration. This is the input shape passed to
 * `defineContainer` and parsed at runtime by `ContainerConfigSchema`.
 */
export type ContainerConfig =
	| DurableObjectContainerConfig
	| StandardContainerConfig;

/**
 * Worker configuration. This is the input shape passed to
 * [`defineWorker`](https://developers.cloudflare.com/workers/wrangler/configuration/).
 *
 * Fields are parsed and normalised at runtime by `WorkerConfigSchema` before
 * being passed to downstream tooling.
 */
export interface WorkerConfig {
	/**
	 * The name of your Worker.
	 */
	name: string;

	/**
	 * A date in the form yyyy-mm-dd, which will be used to determine
	 * which version of the Workers runtime is used.
	 *
	 * More details at https://developers.cloudflare.com/workers/configuration/compatibility-dates
	 */
	compatibilityDate: string;

	/**
	 * A list of flags that enable features from upcoming features of
	 * the Workers runtime, usually used together with `compatibilityDate`.
	 *
	 * More details at https://developers.cloudflare.com/workers/configuration/compatibility-flags/
	 *
	 * @default []
	 */
	compatibilityFlags?: string[];

	/**
	 * The entrypoint module that will be executed.
	 *
	 * May be either a path string (e.g. `"./src/index.ts"`) or a module
	 * namespace imported with the `cf-worker` import attribute.
	 *
	 * @example
	 * ```ts
	 * import { defineConfig, defineWorker } from "@cloudflare/config";
	 * import * as entrypoint from "./src" with { type: "cf-worker" };
	 * const worker = defineWorker({ entrypoint });
	 * export default defineConfig({ worker });
	 * ```
	 */
	entrypoint?: string | WorkerModule;

	/**
	 * Specify the directory of static assets to deploy/serve.
	 *
	 * More details at https://developers.cloudflare.com/workers/frameworks/
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#assets
	 */
	assets?: {
		/** How to handle HTML requests. */
		htmlHandling?:
			| "auto-trailing-slash"
			| "drop-trailing-slash"
			| "force-trailing-slash"
			| "none";

		/** How to handle requests that do not match an asset. */
		notFoundHandling?: "single-page-application" | "404-page" | "none";

		/**
		 * The public URL prefix under which the application is served.
		 */
		basePath?: string;

		/**
		 * Matches will be routed to the User Worker, and matches to negative rules will go to the Asset Worker.
		 *
		 * Can also be `true`, indicating that every request should be routed to the User Worker.
		 */
		runWorkerFirst?: string[] | boolean;
	};

	/**
	 * Custom domains that your Worker should be published to.
	 * Strings serve production traffic only. Objects select production,
	 * Preview traffic, or both; at least one must be enabled.
	 * Domain settings are applied when deploying the parent Worker.
	 * Preview uploads use the parent's existing hosting without applying domains.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#types-of-routes
	 */
	domains?: Array<string | CustomDomain>;

	/**
	 * Event triggers — fetch routes, queue consumers, cron schedules, Email
	 * Routing addresses, and raw sockets — that invoke this Worker.
	 * Construct entries with `triggers.fetch(...)`, `triggers.queue(...)`,
	 * `triggers.scheduled(...)`, `triggers.email(...)`, or
	 * `triggers.connect(...)`.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#triggers
	 */
	triggers?: Trigger[];

	/**
	 * A list of Tail Workers that are bound to this Worker. Each consumer
	 * receives this Worker's tail events through its `tail()` handler.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/observability/logs/tail-workers/
	 *
	 * @default []
	 */
	tailConsumers?: Array<{
		/** The name of the service tail events will be forwarded to. */
		worker: string;
	}>;

	/**
	 * Specify the cache behavior of the Worker.
	 */
	cache?: {
		/** If cache is enabled for this Worker. */
		enabled: boolean;
		/** Whether cached assets may be reused across Worker versions. */
		crossVersionCache?: boolean;
	};

	/**
	 * Specify how the Worker should be located to minimize round-trip time.
	 *
	 * More details: https://developers.cloudflare.com/workers/platform/smart-placement/
	 */
	placement?:
		| { mode: "off" | "smart"; hint?: string }
		| { mode?: "targeted"; region: string }
		| { mode?: "targeted"; host: string }
		| { mode?: "targeted"; hostname: string };

	/**
	 * Specify limits for runtime behavior.
	 * Only supported for the "standard" Usage Model.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#limits
	 */
	limits?: {
		/** Maximum allowed CPU time for a Worker's invocation in milliseconds. */
		cpuMs?: number;
		/** Maximum allowed number of fetch requests that a Worker's invocation can execute. */
		subrequests?: number;
	};

	/**
	 * Send Trace Events from this Worker to Workers Logpush.
	 *
	 * This will not configure a corresponding Logpush job automatically.
	 *
	 * For more information about Workers Logpush, see:
	 * https://blog.cloudflare.com/logpush-for-workers/
	 */
	logpush?: boolean;

	/**
	 * Specify the observability behavior of the Worker.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#observability
	 */
	observability?: {
		/** If observability is enabled for this Worker. */
		enabled?: boolean;
		/** The sampling rate. */
		headSamplingRate?: number;
		/**
		 * Whether query strings are removed from request URLs in logs and traces.
		 *
		 * @default false
		 */
		redactQueryString?: boolean;
		/** Real-time Issues settings for this Worker. */
		issues?: {
			/** Whether real-time Issues are enabled. */
			enabled?: boolean;
		};
		logs?: {
			enabled?: boolean;
			/** The sampling rate. */
			headSamplingRate?: number;
			/** Set to false to disable invocation logs. */
			invocationLogs?: boolean;
			/**
			 * If logs should be persisted to the Cloudflare observability platform where they can be queried in the dashboard.
			 *
			 * @default true
			 */
			persist?: boolean;
			/**
			 * What destinations logs emitted from the Worker should be sent to.
			 *
			 * @default []
			 */
			destinations?: string[];
		};
		traces?: {
			enabled?: boolean;
			/** The sampling rate. */
			headSamplingRate?: number;
			/**
			 * If traces should be persisted to the Cloudflare observability platform where they can be queried in the dashboard.
			 *
			 * @default true
			 */
			persist?: boolean;
			/**
			 * What destinations traces emitted from the Worker should be sent to.
			 *
			 * @default []
			 */
			destinations?: string[];
		};
	};

	/**
	 * Cloudflare Access configuration for this Worker.
	 */
	access?: {
		/** Local development simulation of Cloudflare Access authentication. */
		dev?: {
			/** The Access application audience tag (`aud`). */
			aud: string;
			/** Mock identity returned by `ctx.access.getIdentity()`. */
			identity?: Record<string, unknown>;
		};
	};

	/**
	 * Cloudflare Images configuration for this Worker. The Images binding
	 * itself is declared in `env`.
	 */
	images?: {
		/** Configures `/cdn-cgi/image/...` URL transformations for this Worker. */
		urlTransformations?: {
			/**
			 * Whether URL transformations are enabled. Set to `false` to disable
			 * them, overriding any zone-level setting.
			 */
			enabled: boolean;
			/**
			 * Origins that images may be fetched from, e.g. `"images.example.com"`,
			 * `"*.example.com"` or `"images.example.com/uploads/"`, without the protocol.
			 * When set, only these origins are allowed; the Worker's own zone isn't implied.
			 * Use `["*"]` to allow any origin, which is less secure as anyone can then
			 * use this Worker to transform images from any site. At most 10 entries.
			 */
			allowedOrigins?: string[];
		};
	};

	/**
	 * Whether we use `<name>.<subdomain>.workers.dev` to
	 * test and deploy your Worker.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#workersdev
	 *
	 * @default true
	 */
	workersDev?: boolean;

	/**
	 * Whether we use `<version>-<name>.<subdomain>.workers.dev` to
	 * serve Preview URLs for your Worker.
	 *
	 * @default false
	 */
	previewUrls?: boolean;

	/**
	 * Experimental features. Fields here may change or be removed without a
	 * major version bump.
	 *
	 * @default {}
	 */
	experimental?: {
		/**
		 * A list of Streaming Tail Workers that are bound to this Worker. Each
		 * consumer receives this Worker's tail events through its
		 * `tailStream()` handler.
		 *
		 * @default []
		 */
		streamingTailConsumers?: Array<{
			/** The name of the service streaming tail events will be forwarded to. */
			worker: string;
		}>;
		/**
		 * Designates this Worker as an internal-only "first-party" Worker.
		 *
		 * @internal
		 */
		firstPartyWorker?: boolean;
	};

	/**
	 * "Unsafe" tables for runtime features that aren't directly supported by
	 * this configuration. Values are forwarded verbatim in the Worker's
	 * upload metadata.
	 *
	 * @default {}
	 */
	unsafe?: {
		/**
		 * Arbitrary key/value pairs that will be included in the uploaded metadata.  Values specified
		 * here will always be applied to metadata last, so can add new or override existing fields.
		 */
		metadata?: Record<string, unknown>;
		/**
		 * Used for internal capnp uploads for the Workers runtime.
		 */
		capnp?:
			| {
					basePath: string;
					sourceSchemas: string[];
					compiledSchema?: never;
			  }
			| {
					basePath?: never;
					sourceSchemas?: never;
					compiledSchema: string;
			  };
	};

	/**
	 * Bindings exposed on the Worker's `env` object. Construct entries with
	 * `bindings.kv(...)`, `bindings.r2(...)`, etc. Entries set to `false`,
	 * `null`, or `undefined` are omitted, which allows bindings to be included
	 * conditionally.
	 */
	env?: Record<string, Binding | false | null | undefined>;

	/**
	 * Configuration for named exports declared by the Worker. Each entry's
	 * key is the exported class name; the value configures the export.
	 *
	 * - Construct entries with `exports.durableObject(...)`.
	 * - Declares Durable Object classes exported from this Worker.
	 *   For more information about Durable Objects, see the documentation at
	 *   https://developers.cloudflare.com/workers/learning/using-durable-objects.
	 *   For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#durable-objects.
	 *
	 * - Construct entries with `exports.workflow(...)`.
	 * - Declares Workflows defined by this Worker.
	 *   For more information about Workflows, see the documentation at
	 *   https://developers.cloudflare.com/workflows/.
	 */
	exports?: Record<string, Export>;
}
