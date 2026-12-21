/** The hand-authored public configuration types for `@cloudflare/config`. */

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
	FederatedCredentialBinding,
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
	OtlpBinding,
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

/**
 * A [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
 * that serves production traffic, Previews, or both. At least one of
 * `production` and `previews` must be `true`.
 */
export interface CustomDomain {
	/** The hostname, such as `"app.example.com"`. */
	hostname: string;
	/** Whether the hostname serves production traffic. */
	production: boolean;
	/**
	 * Whether subdomains of the hostname serve
	 * [Previews](https://developers.cloudflare.com/workers/previews/custom-domains/).
	 */
	previews: boolean;
}

/**
 * The [`workers.dev`](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
 * settings of a Worker, set separately. A setting that is not set gets its
 * default. The email address needs the workers.dev URL, so `email` can't be
 * `true` when `http` is `false`.
 */
export type WorkersDevSettings =
	| {
			/**
			 * Whether the Worker is served on its workers.dev URL,
			 * `<name>.<subdomain>.workers.dev`. Defaults to `true` when the Worker
			 * has no fetch triggers or `domains`, and `false` otherwise.
			 */
			http?: true;
			/**
			 * Whether a Worker that exports an `email()` handler receives mail at
			 * `<name>@<subdomain>.workers.dev`. This is a beta feature, and the
			 * account must be in the beta. It is off by default during the beta. It
			 * needs the workers.dev URL, so a Worker that has fetch triggers or
			 * `domains` must also set `http` to `true`.
			 */
			email?: boolean;
	  }
	| {
			/**
			 * Whether the Worker is served on its workers.dev URL,
			 * `<name>.<subdomain>.workers.dev`. Defaults to `true` when the Worker
			 * has no fetch triggers or `domains`, and `false` otherwise.
			 */
			http?: boolean;
			/**
			 * Whether a Worker that exports an `email()` handler receives mail at
			 * `<name>@<subdomain>.workers.dev`. It needs the workers.dev URL, so it
			 * can't be `true` when `http` is `false`.
			 */
			email?: false;
	  };

/** Global settings. */
export interface Settings {
	/**
	 * The ID of the Cloudflare account to use. The `CLOUDFLARE_ACCOUNT_ID`
	 * environment variable takes precedence, but a deploy fails if they differ.
	 */
	accountId?: string;
	/**
	 * The compliance region to use for API requests. The
	 * `CLOUDFLARE_COMPLIANCE_REGION` environment variable takes precedence.
	 *
	 * @default "public"
	 */
	complianceRegion?: "public" | "fedramp-high";
}

/**
 * The default export of `cloudflare.config.ts`, defined with `defineConfig`.
 * Refer to
 * [Programmatic configuration](https://developers.cloudflare.com/cf/projects/cloudflare-config/).
 */
export interface CloudflareConfig extends Settings {
	/** The project's Worker. */
	worker?: ConfigInput<WorkerConfig>;
	/**
	 * The project's [Container](https://developers.cloudflare.com/containers/)
	 * applications. Link each one to a Durable Object with the `container`
	 * option of `exports.durableObject()`.
	 */
	containers?: ConfigInput<ContainerConfig>[];
}

/** An entry in a Worker's `env`. */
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
	| FederatedCredentialBinding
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
	| OtlpBinding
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

/** An entry in a Worker's `triggers`. */
type Trigger =
	| ConnectTrigger
	| EmailTrigger
	| FetchTrigger
	| QueueConsumerTrigger
	| ScheduledTrigger;

/** An entry in a Worker's `exports`. */
type Export =
	| DurableObjectCreatedExport
	| DurableObjectDeletedExport
	| DurableObjectRenamedExport
	| DurableObjectTransferredExport
	| DurableObjectExpectingTransferExport
	| WorkerEntrypointExport
	| WorkflowExport;

/** A Container image: a Dockerfile to build, or an existing image. */
type ContainerImage =
	| {
			/** The path to the Dockerfile to build. */
			dockerfile: string;
			/**
			 * The build context directory. Defaults to the directory that contains
			 * `dockerfile`.
			 */
			buildContext?: string;
			/** Build arguments, available only at build time. */
			buildVars?: Record<string, string>;
	  }
	| {
			/**
			 * A reference to an existing image. Refer to
			 * [Image management](https://developers.cloudflare.com/containers/guides/image-management/)
			 * for supported registries.
			 */
			reference: string;
	  };

/** An image source accepted for a Durable Object-managed Container. */
type DurableObjectContainerImage = ContainerImage & {
	/**
	 * Jurisdictions whose managed registries store this image. A Dockerfile
	 * image is pushed to each jurisdiction's registry, and a `reference` must
	 * already be in each of them. `eu` uses `eu.registry.cloudflare.com`,
	 * `fedramp` uses the FedRAMP Moderate registry,
	 * `frm.registry.cloudflare.com`, `retail` uses `registry.cloudflare.com`, and
	 * `us` uses `us.registry.cloudflare.com`. Without `jurisdictions`, the image
	 * uses the default managed registry.
	 *
	 * A `reference` is either in one of these registries, or has no registry
	 * host (`<account-id>/<repository>@sha256:<digest>`). An image in one
	 * registry runs from its full reference. An image in several registries runs
	 * from a reference without a registry host, which each Container pulls from
	 * the registry of its own jurisdiction, with no fallback to the retail
	 * registry. `eu` and `us` Containers can also run an image that is only in
	 * the retail registry, such as one without `jurisdictions`, but take no
	 * snapshots while doing so. Not supported in the FedRAMP High compliance
	 * region, which has a single registry.
	 */
	jurisdictions?: ("eu" | "fedramp" | "retail" | "us")[];
};

/** Observability settings for a Container application. */
export interface ContainerObservabilityConfig {
	/** Whether logs are enabled. Shorthand for `logs.enabled`. */
	enabled?: boolean;
	/** Log settings. */
	logs?: {
		/** Whether logs are enabled. */
		enabled?: boolean;
	};
}

/**
 * Observability settings for a Container application with instance targeting.
 */
type StandardContainerObservabilityConfig = ContainerObservabilityConfig &
	(
		| {
				/** The percentage of instances that observability settings apply to. */
				targetInstancePercentage?: number;
				targetInstanceCount?: never;
		  }
		| {
				targetInstancePercentage?: never;
				/** The number of instances that observability settings apply to. */
				targetInstanceCount?: number;
		  }
	);

/** Fields shared by all Container application configs. */
interface BaseContainerConfig {
	/** The name of the Container application. */
	name: string;

	/**
	 * Container application settings that this config does not model, passed
	 * through without validation.
	 *
	 * @hidden
	 */
	unsafe?: Record<string, unknown>;

	/**
	 * [SSH](https://developers.cloudflare.com/containers/guides/ssh/) access to
	 * the application's instances, which is enabled by default.
	 */
	ssh?: {
		/**
		 * Whether users with write access to the application can connect over SSH.
		 */
		enabled: boolean;
		/**
		 * The port that the SSH server listens on.
		 *
		 * @default 22
		 */
		port?: number;
	};

	/** Public keys that can connect over SSH. */
	authorizedKeys?: Array<{
		/** The name of the key. */
		name: string;
		/** The public key. */
		publicKey: string;
	}>;
}

/**
 * A Container application with one image and instance type for all of its
 * instances. Refer to
 * [Scheduling policies](https://developers.cloudflare.com/containers/configuration/scheduling-policy/).
 */
export interface StandardContainerConfig extends BaseContainerConfig {
	/** Observability settings for the application. */
	observability?: StandardContainerObservabilityConfig;

	/** The image that the application's instances run. */
	image: ContainerImage;

	/**
	 * The maximum number of instances that can run at the same time.
	 *
	 * @default 20
	 */
	maxInstances?: number;

	/**
	 * The vCPU, memory, and disk of each instance, as a named
	 * [instance type](https://developers.cloudflare.com/containers/platform/limits/#instance-types)
	 * or custom values:
	 *
	 * - `"lite"`: 1/16 vCPU, 256 MiB memory, 2 GB disk
	 * - `"basic"`: 1/4 vCPU, 1 GiB memory, 4 GB disk
	 * - `"standard-1"`: 1/2 vCPU, 4 GiB memory, 8 GB disk
	 * - `"standard-2"`: 1 vCPU, 6 GiB memory, 12 GB disk
	 * - `"standard-3"`: 2 vCPU, 8 GiB memory, 16 GB disk
	 * - `"standard-4"`: 4 vCPU, 12 GiB memory, 20 GB disk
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
				/**
				 * The number of vCPUs.
				 *
				 * @default 0.0625
				 */
				vcpu?: number;
				/**
				 * The memory, in MiB.
				 *
				 * @default 256
				 */
				memoryMib?: number;
				/**
				 * The disk space, in MB.
				 *
				 * @default 2000
				 */
				diskMb?: number;
		  };

	/**
	 * The scheduling policy of the application. The `"default"` policy is
	 * deprecated.
	 *
	 * @default "default"
	 */
	schedulingPolicy?: "default" | "regional";

	/**
	 * Constraints on where the application's
	 * [instances are placed](https://developers.cloudflare.com/containers/concepts/placement/#placement-constraints-for-the-default-policy).
	 */
	constraints?: {
		/** The regions that instances can run in. */
		regions?: Array<
			"ENAM" | "WNAM" | "EEUR" | "WEUR" | "APAC" | "SAM" | "ME" | "OC" | "AFR"
		>;
		/** The compliance boundary that instances run in. */
		jurisdiction?: "eu" | "fedramp" | "us";
	};

	/**
	 * How changes are
	 * [rolled out](https://developers.cloudflare.com/containers/configuration/rollouts/)
	 * to running instances.
	 */
	rollout?: {
		/**
		 * How rollouts progress. `"full-auto"` progresses through the steps
		 * automatically, `"full-manual"` waits for each step to be progressed
		 * manually, and `"none"` does not update running instances.
		 *
		 * @default "full-auto"
		 * @hidden
		 */
		kind?: "full-auto" | "none" | "full-manual";
		/**
		 * The percentage of instances updated at each step. A number sets a fixed
		 * step size of 5, 10, 20, 25, 50, or 100. An array sets the cumulative
		 * percentage after each step, ending in 100.
		 *
		 * @default [10, 100]
		 *
		 * @example
		 * ```ts
		 * stepPercentage: [10, 50, 100]
		 * ```
		 */
		stepPercentage?: number | number[];
		/**
		 * How long, in seconds, an instance must have been connected to its
		 * Durable Object before a rollout can replace it.
		 *
		 * @default 0
		 */
		activeGracePeriod?: number;
	};
}

/**
 * A Container application whose Durable Object chooses the image and instance
 * type when it starts each instance. Refer to
 * [Scheduling policies](https://developers.cloudflare.com/containers/configuration/scheduling-policy/#use-the-durable-object-scheduling-policy).
 */
export interface DurableObjectContainerConfig extends BaseContainerConfig {
	/** The scheduling policy of the application. */
	schedulingPolicy: "durable-object";
	/** Observability settings for the application. */
	observability?: ContainerObservabilityConfig;
	/**
	 * Named images that the Durable Object can start, available as
	 * `ctx.container.images.<name>`.
	 */
	images?: Record<string, DurableObjectContainerImage>;
}

/**
 * A [Container](https://developers.cloudflare.com/containers/) application,
 * added to `containers` and usually defined with `defineContainer`. Its
 * `schedulingPolicy` selects its shape.
 */
export type ContainerConfig =
	| DurableObjectContainerConfig
	| StandardContainerConfig;

/**
 * A Worker, set as `worker` in the config. Refer to
 * [Configure the Worker](https://developers.cloudflare.com/cf/projects/cloudflare-config/#configure-the-worker).
 */
export interface WorkerConfig {
	/** The name of the Worker. */
	name: string;

	/**
	 * The [compatibility date](https://developers.cloudflare.com/workers/configuration/compatibility-dates/)
	 * in `yyyy-mm-dd` format. The Worker gets the runtime behavior changes made
	 * up to this date.
	 */
	compatibilityDate: string;

	/**
	 * [Compatibility flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/)
	 * that turn individual runtime behavior changes on or off, regardless of
	 * `compatibilityDate`.
	 *
	 * @example
	 * ```ts
	 * compatibilityFlags: ["nodejs_compat"]
	 * ```
	 */
	compatibilityFlags?: string[];

	/**
	 * The Worker's entrypoint module. Import it with the `cf-worker` import
	 * attribute so that types are inferred from it, or set its path. Omit it for
	 * a Worker that only serves static assets.
	 *
	 * @example
	 * ```ts
	 * import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
	 *
	 * export default defineConfig({
	 *   worker: {
	 *     name: "my-worker",
	 *     compatibilityDate: "2026-12-01",
	 *     entrypoint,
	 *   },
	 * });
	 * ```
	 */
	entrypoint?: string | WorkerModule;

	/**
	 * How requests are routed to the Worker's
	 * [static assets](https://developers.cloudflare.com/workers/static-assets/).
	 * The build tool determines which files are assets.
	 */
	assets?: {
		/**
		 * How requests for HTML files are handled. Refer to
		 * [HTML handling](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/).
		 *
		 * @default "auto-trailing-slash"
		 */
		htmlHandling?:
			| "auto-trailing-slash"
			| "drop-trailing-slash"
			| "force-trailing-slash"
			| "none";

		/**
		 * How requests that do not match an asset are handled. Refer to
		 * [Routing behavior](https://developers.cloudflare.com/workers/static-assets/#routing-behavior).
		 *
		 * @default "none"
		 */
		notFoundHandling?: "single-page-application" | "404-page" | "none";

		/**
		 * The URL path prefix that assets are served from, such as `"/docs"`.
		 * Refer to
		 * [Serving a subdirectory](https://developers.cloudflare.com/workers/static-assets/routing/advanced/serving-a-subdirectory/).
		 *
		 * @default "/"
		 */
		basePath?: string;

		/**
		 * Whether requests
		 * [invoke the Worker first](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/#run-your-worker-script-first),
		 * before assets are matched. `true` applies to all requests, and path
		 * patterns to matching requests. Patterns prefixed with `!` are excluded.
		 *
		 * @default false
		 *
		 * @example
		 * ```ts
		 * runWorkerFirst: ["/api/*", "!/api/docs/*"]
		 * ```
		 */
		runWorkerFirst?: string[] | boolean;
	};

	/**
	 * [Custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
	 * that serve the Worker. A string serves production traffic. Use a
	 * `CustomDomain` object to also, or only, serve Previews. Domain settings are
	 * applied when the Worker is deployed. Preview uploads use the existing
	 * domains without applying them.
	 *
	 * @example
	 * ```ts
	 * domains: [
	 *   "example.com",
	 *   { hostname: "app.example.com", production: true, previews: true },
	 * ]
	 * ```
	 */
	domains?: Array<string | CustomDomain>;

	/**
	 * Event triggers that invoke the Worker: fetch routes, queue consumers, cron
	 * schedules, Email Routing addresses, and raw sockets. Create entries with
	 * `triggers.fetch()`, `triggers.queue()`, `triggers.scheduled()`,
	 * `triggers.email()`, or `triggers.connect()`. Refer to
	 * [Declare triggers](https://developers.cloudflare.com/cf/projects/cloudflare-config/#declare-triggers).
	 */
	triggers?: Trigger[];

	/**
	 * [Tail Workers](https://developers.cloudflare.com/workers/observability/logs/tail-workers/)
	 * that receive the Worker's tail events in their `tail()` handler.
	 */
	tailConsumers?: Array<{
		/** The name of the Tail Worker. */
		worker: string;
	}>;

	/**
	 * [Workers Cache](https://developers.cloudflare.com/workers/cache/configuration/)
	 * settings for the Worker.
	 */
	cache?: {
		/** Whether caching is enabled. */
		enabled: boolean;
		/**
		 * Whether cached responses are shared between Worker versions.
		 *
		 * @default false
		 */
		crossVersionCache?: boolean;
	};

	/**
	 * [Placement](https://developers.cloudflare.com/workers/configuration/placement/)
	 * settings, which control where the Worker runs.
	 *
	 * @example
	 * ```ts
	 * placement: { mode: "smart" }
	 * ```
	 */
	placement?:
		| {
				/** The placement mode. */
				mode: "off" | "smart";
				/** A location hint that Smart Placement uses to place the Worker. */
				hint?: string;
		  }
		| {
				/** The placement mode. */
				mode?: "targeted";
				/**
				 * The cloud region to run the Worker near, such as `"aws:us-east-1"`.
				 */
				region: string;
		  }
		| {
				/** The placement mode. */
				mode?: "targeted";
				/**
				 * The host and port to run the Worker near, such as
				 * `"db.example.com:5432"`.
				 */
				host: string;
		  }
		| {
				/** The placement mode. */
				mode?: "targeted";
				/** The hostname to run the Worker near, such as `"api.example.com"`. */
				hostname: string;
		  };

	/**
	 * [Limits](https://developers.cloudflare.com/workers/platform/limits/) for
	 * each invocation of the Worker. They are enforced when deployed, not during
	 * local development.
	 */
	limits?: {
		/** The maximum CPU time per invocation, in milliseconds. */
		cpuMs?: number;
		/** The maximum number of subrequests per invocation. */
		subrequests?: number;
	};

	/**
	 * Whether the Worker's trace events are sent to
	 * [Workers Logpush](https://developers.cloudflare.com/workers/observability/logs/logpush/).
	 * This does not create a Logpush job.
	 *
	 * @default false
	 */
	logpush?: boolean;

	/**
	 * [Observability](https://developers.cloudflare.com/workers/observability/)
	 * settings for the Worker's logs and traces.
	 */
	observability?: {
		/** Whether logs are enabled. Shorthand for `logs.enabled`. */
		enabled?: boolean;
		/**
		 * The fraction of requests that are logged, from `0` to `1`.
		 *
		 * @default 1
		 */
		headSamplingRate?: number;
		/**
		 * Whether query strings are removed from request URLs in logs and traces.
		 *
		 * @default false
		 */
		redactQueryString?: boolean;
		/** [Workers Issues](https://developers.cloudflare.com/workers/observability/issues/) settings. */
		issues?: {
			/** Whether Issues are enabled. */
			enabled?: boolean;
		};
		/**
		 * [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)
		 * settings.
		 */
		logs?: {
			/** Whether logs are enabled. */
			enabled?: boolean;
			/**
			 * The fraction of requests that are logged, from `0` to `1`.
			 *
			 * @default 1
			 */
			headSamplingRate?: number;
			/**
			 * Whether [invocation logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs)
			 * are recorded.
			 *
			 * @default true
			 */
			invocationLogs?: boolean;
			/**
			 * Whether logs are stored by Cloudflare, where they can be queried in the
			 * dashboard.
			 *
			 * @default true
			 */
			persist?: boolean;
			/**
			 * The names of the
			 * [OpenTelemetry destinations](https://developers.cloudflare.com/workers/observability/opentelemetry-export/)
			 * that logs are exported to.
			 */
			destinations?: string[];
		};
		/**
		 * [Tracing](https://developers.cloudflare.com/workers/observability/traces/)
		 * settings.
		 */
		traces?: {
			/** Whether traces are enabled. */
			enabled?: boolean;
			/**
			 * The fraction of requests that are traced, from `0` to `1`.
			 *
			 * @default 1
			 */
			headSamplingRate?: number;
			/**
			 * Whether traces are stored by Cloudflare, where they can be queried in
			 * the dashboard.
			 *
			 * @default true
			 */
			persist?: boolean;
			/**
			 * The names of the
			 * [OpenTelemetry destinations](https://developers.cloudflare.com/workers/observability/opentelemetry-export/)
			 * that traces are exported to.
			 */
			destinations?: string[];
		};
	};

	/**
	 * [Cloudflare Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)
	 * settings for the Worker.
	 */
	access?: {
		/**
		 * Simulated Access authentication for
		 * [local development](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#test-ctxaccess-locally).
		 */
		dev?: {
			/** The Access application audience tag (`aud`). */
			aud: string;
			/** The identity returned by `ctx.access.getIdentity()`. */
			identity?: Record<string, unknown>;
		};
	};

	/**
	 * [Cloudflare Images](https://developers.cloudflare.com/images/) settings
	 * for the Worker. To use Images from the Worker's code, add an Images
	 * binding to `env`.
	 */
	images?: {
		/**
		 * Settings for
		 * [transformation URLs](https://developers.cloudflare.com/images/optimization/transformations/url/#worker-configuration)
		 * under `/cdn-cgi/image/`.
		 */
		urlTransformations?: {
			/**
			 * Whether transformation URLs are enabled. Set it to `false` to disable
			 * them, overriding any zone setting.
			 */
			enabled: boolean;
			/**
			 * The origins that source images can be fetched from, without the
			 * protocol, such as `"images.example.com"`, `"*.example.com"`, or
			 * `"images.example.com/uploads/"`. When set, only these origins are
			 * allowed, and the Worker's own zone is not implied. `["*"]` allows any
			 * origin, which lets anyone use the Worker to transform images from any
			 * site. Up to 10 entries.
			 */
			allowedOrigins?: string[];
		};
	};

	/**
	 * Whether the Worker is served on its
	 * [`workers.dev`](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
	 * URL, `<name>.<subdomain>.workers.dev`. Defaults to `true` when the Worker
	 * has no fetch triggers or `domains`, and `false` otherwise.
	 *
	 * Set it to an object to set the workers.dev URL (`http`) and the
	 * workers.dev email address (`email`) separately.
	 *
	 * @example
	 * ```ts
	 * workersDev: { http: true, email: true }
	 * ```
	 */
	workersDev?: boolean | WorkersDevSettings;

	/**
	 * Whether [Version URLs](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/),
	 * such as `<version-prefix>-<name>.<subdomain>.workers.dev`, and
	 * `workers.dev` Preview URLs are enabled. Defaults to whether the
	 * workers.dev URL is on (see `workersDev`).
	 */
	previewUrls?: boolean;

	/**
	 * Experimental features. They may change or be removed without a major
	 * version bump.
	 */
	experimental?: {
		/**
		 * [Tail Workers](https://developers.cloudflare.com/workers/observability/logs/tail-workers/)
		 * that receive the Worker's tail events in their `tailStream()` handler.
		 */
		streamingTailConsumers?: Array<{
			/** The name of the Tail Worker. */
			worker: string;
		}>;
		/**
		 * Whether the Worker is an internal-only first-party Worker.
		 *
		 * @internal
		 */
		firstPartyWorker?: boolean;
	};

	/**
	 * Worker settings that this config does not model, passed through without
	 * validation.
	 */
	unsafe?: {
		/**
		 * Fields added to the Worker's upload metadata, which override fields set
		 * by the rest of the config.
		 */
		metadata?: Record<string, unknown>;
		/**
		 * Cap'n Proto schemas to upload with the Worker, as source schemas or a
		 * compiled schema.
		 */
		capnp?:
			| {
					/** The directory that `sourceSchemas` are resolved from. */
					basePath: string;
					/** The paths of the `.capnp` source schemas. */
					sourceSchemas: string[];
					compiledSchema?: never;
			  }
			| {
					basePath?: never;
					sourceSchemas?: never;
					/** The path of a compiled schema. */
					compiledSchema: string;
			  };
	};

	/**
	 * Bindings on the Worker's `env` object, keyed by name. Create entries with
	 * the `bindings` methods, such as `bindings.kv()`. Entries set to `false`,
	 * `null`, or `undefined` are omitted, so bindings can be included
	 * conditionally. Refer to
	 * [Declare bindings](https://developers.cloudflare.com/cf/projects/cloudflare-config/#declare-bindings).
	 */
	env?: Record<string, Binding | false | null | undefined>;

	/**
	 * Settings for the Worker's exports, keyed by export name: `default` or the
	 * name of an exported class. Create entries with `exports.worker()`,
	 * `exports.durableObject()`, or `exports.workflow()`. Refer to
	 * [Declare exports](https://developers.cloudflare.com/cf/projects/cloudflare-config/#declare-exports).
	 */
	exports?: Record<string, Export>;
}
