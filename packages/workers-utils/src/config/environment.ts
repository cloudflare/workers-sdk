/**
 * Wrangler configuration types. The JSDoc on these fields is also the source
 * of truth for the equivalent fields in `@cloudflare/config`
 * (`packages/config/src/types.ts` — `WorkerConfig` — and the binding option
 * interfaces in `packages/config/src/config.ts`). When editing prose here,
 * mirror the changes there.
 */

import type { Json } from "../types";

/**
 * The `Environment` interface declares all the configuration fields that
 * can be specified for an environment.
 *
 * This could be the top-level default environment, or a specific named environment.
 */
export interface Environment
	extends EnvironmentInheritable, EnvironmentNonInheritable {}

type SimpleRoute = string;
/** AWS SigV4 credentials for miniflare's local S3-compatible endpoint */
export interface LocalS3Credentials {
	accessKeyId: string;
	secretAccessKey: string;
}

export type ZoneIdRoute = {
	pattern: string;
	zone_id: string;
	custom_domain?: boolean;
};
export type ZoneNameRoute = {
	pattern: string;
	zone_name: string;
	custom_domain?: boolean;
};
export type CustomDomainRoute = {
	pattern: string;
	custom_domain: boolean;
	enabled?: boolean;
	previews_enabled?: boolean;
};
/**
 * The parts of the `workers_dev` setting. Both parts are optional. A part that
 * is not set gets its default: `url` is on unless routes are configured, and
 * `email` is off during the beta.
 */
export type WorkersDevSettings = {
	/**
	 * Whether the Worker is served on its workers.dev URL,
	 * <name>.<subdomain>.workers.dev.
	 * The default is false when routes are configured.
	 *
	 * @default true
	 */
	url?: boolean;
	/**
	 * Whether a Worker that exports an `email()` handler receives email at
	 * <name>@<subdomain>.workers.dev. This is a beta feature, and the account
	 * must be in the beta. It is off by default during the beta.
	 *
	 * The address needs the workers.dev URL, so `email: true` is a
	 * configuration error when `url` is false, or when `url` is not set and
	 * routes are configured.
	 *
	 * When not set, a deploy resets it to the default, and warns when this
	 * clears a value that was set in the dashboard.
	 */
	email?: boolean;
};

export type Route =
	| SimpleRoute
	| ZoneIdRoute
	| ZoneNameRoute
	| CustomDomainRoute;

/**
 * Configuration in wrangler for Cloudchamber
 */
export type CloudchamberConfig = {
	image?: string;
	location?: string;
	instance_type?:
		| "dev"
		| "basic"
		| "standard"
		| "lite"
		| "standard-1"
		| "standard-2"
		| "standard-3"
		| "standard-4";
	vcpu?: number;
	memory?: string;
	ipv4?: boolean;
};

type UnsafeBinding = {
	/**
	 * The name of the binding provided to the Worker
	 */
	name: string;
	/**
	 * The 'type' of the unsafe binding.
	 */
	type: string;
	dev?: {
		plugin: {
			/**
			 * Package is the bare specifier of the package that exposes plugins to integrate into Miniflare via a named `plugins` export.
			 * @example "@cloudflare/my-external-miniflare-plugin"
			 */
			package: string;
			/**
			 * Plugin is the name of the plugin exposed by the package.
			 * @example "MY_UNSAFE_PLUGIN"
			 */
			name: string;
		};

		/**
		 * Optional mapping of unsafe bindings names to options provided for the plugin.
		 */
		options?: Record<string, unknown>;
	};
	[key: string]: unknown;
};

/** Jurisdictions a Durable Object-managed Container image can be stored in. */
export const DURABLE_OBJECT_CONTAINER_IMAGE_JURISDICTIONS = [
	"eu",
	"fedramp",
	"retail",
	"us",
] as const;

export type DurableObjectContainerImageJurisdiction =
	(typeof DURABLE_OBJECT_CONTAINER_IMAGE_JURISDICTIONS)[number];

/**
 * An image Wrangler prepares for a Durable Object-managed container.
 */
export type DurableObjectContainerImage =
	| {
			/**
			 * Path to the Dockerfile Wrangler builds and pushes.
			 */
			dockerfile: string;
			/**
			 * Build context, relative to the Wrangler configuration file.
			 * Defaults to the Dockerfile's directory.
			 */
			build_context?: string;
			/** Variables available to the image only while it is being built. */
			build_vars?: Record<string, string>;
			/**
			 * Jurisdictions whose managed registries Wrangler pushes this image to:
			 * `eu` uses `eu.registry.cloudflare.com`, `fedramp` uses the FedRAMP
			 * Moderate registry, `frm.registry.cloudflare.com`, `retail` uses
			 * `registry.cloudflare.com`, and `us` uses `us.registry.cloudflare.com`.
			 * Without `jurisdictions`, the default managed registry is used.
			 *
			 * An image in one registry runs from its full reference. An image in
			 * several registries runs from a reference without a registry host,
			 * which each Container pulls from the registry of its own jurisdiction,
			 * with no fallback to the retail registry. `eu` and `us` Containers can
			 * also run an image that is only in the retail registry, such as one
			 * without `jurisdictions`, but take no snapshots while doing so.
			 * Not supported in the FedRAMP High compliance region, which has a
			 * single registry.
			 */
			jurisdictions?: DurableObjectContainerImageJurisdiction[];
			image?: never;
	  }
	| {
			/**
			 * Digest-pinned image, either in one of the managed registries of the
			 * image's `jurisdictions` (the default managed registry without them),
			 * or without a registry host:
			 * `<account-id>/<repository>@sha256:<digest>`.
			 */
			image: string;
			/**
			 * Jurisdictions whose managed registries store this image: `eu` uses
			 * `eu.registry.cloudflare.com`, `fedramp` uses the FedRAMP Moderate
			 * registry, `frm.registry.cloudflare.com`, `retail` uses
			 * `registry.cloudflare.com`, and `us` uses `us.registry.cloudflare.com`.
			 *
			 * An image in one registry runs from its full reference. An image in
			 * several registries runs from a reference without a registry host,
			 * which each Container pulls from the registry of its own jurisdiction,
			 * with no fallback to the retail registry. `eu` and `us` Containers can
			 * also run an image that is only in the retail registry, such as one
			 * without `jurisdictions`, but take no snapshots while doing so.
			 * Not supported in the FedRAMP High compliance region, which has a
			 * single registry.
			 */
			jurisdictions?: DurableObjectContainerImageJurisdiction[];
			dockerfile?: never;
			build_context?: never;
			build_vars?: never;
	  };

/**
 * Configuration for a container application.
 */
export type ContainerObservability = {
	/** If observability is enabled for this container application */
	enabled?: boolean;
	logs?: {
		enabled?: boolean;
	};
	/**
	 * Percentage of instances to target with application-level observability hot reloads.
	 * Mutually exclusive with `target_instance_count`.
	 */
	target_instance_percentage?: number;
	/**
	 * Number of instances to target with application-level observability hot reloads.
	 * Mutually exclusive with `target_instance_percentage`.
	 */
	target_instance_count?: number;
};

export type ContainerApp = {
	// TODO: fill out the entire type

	/**
	 * Name of the application.
	 *
	 * This is also the identifier used to reference the container from a Durable
	 * Object's `exports` entry via its `container` field.
	 *
	 * @optional Defaults to `worker_name-class_name` if not specified. A name is
	 * required when `class_name` is not set, since there is no class name to
	 * derive the default from.
	 */
	name?: string;

	// not used when deploying container with wrangler deploy
	/**
	 * Number of application instances
	 * @deprecated
	 * @hidden
	 */
	instances?: number;

	/**
	 * Number of maximum application instances.
	 * @optional
	 */
	max_instances?: number;

	/**
	 * The path to a Dockerfile, or an image URI for the Cloudflare registry.
	 */
	image?: string;

	/**
	 * Named images available to a Durable Object-managed container through
	 * `ctx.container.images`.
	 *
	 * Only supported when `scheduling_policy` is `"durable_object"`.
	 * When omitted, run `wrangler deploy` to provision the application before
	 * uploading versions. Version deployments use its existing application.
	 */
	images?: Record<string, DurableObjectContainerImage>;

	/**
	 * Build context of the application.
	 * @optional - defaults to the directory of `image`.
	 */
	image_build_context?: string;

	/**
	 * Image variables available to the image at build-time only.
	 * For runtime env vars, refer to https://developers.cloudflare.com/containers/examples/env-vars-and-secrets/
	 * @optional
	 */
	image_vars?: Record<string, string>;

	/**
	 * The class name of the Durable Object the container is connected to.
	 *
	 * @optional Instead of naming the Durable Object here, you can reference this
	 * container from the Durable Object's `exports` entry via its `container`
	 * field. Exactly one of the two directions must be configured.
	 */
	class_name?: string;

	/**
	 * Specify the observability behavior of this container application.
	 *
	 * When set, this overrides the root `observability` config for this container.
	 * Durable Object-managed Containers only support enabling or disabling logs.
	 * Their settings are application-wide, and omitted settings preserve the
	 * existing application rather than inheriting root Worker observability.
	 */
	observability?: ContainerObservability;

	/**
	 * The scheduling policy of the application
	 * @optional
	 * `"durable_object"` makes each Durable Object instance own its Container.
	 * In that mode, `name`, `class_name`, `scheduling_policy`, `images`,
	 * application-wide log `observability`, `ssh`, and `authorized_keys` are
	 * supported on this entry.
	 *
	 * @default "default"
	 */
	scheduling_policy?: "default" | "durable_object" | "moon" | "regional";

	/**
	 * The instance type to be used for the container.
	 * Select from one of the following named instance types:
	 *  - lite: 1/16 vCPU, 256 MiB memory, and 2 GB disk
	 *  - basic: 1/4 vCPU, 1 GiB memory, and 4 GB disk
	 *  - standard-1: 1/2 vCPU, 4 GiB memory, and 8 GB disk
	 *  - standard-2: 1 vCPU, 6 GiB memory, and 12 GB disk
	 *  - standard-3: 2 vCPU, 8 GiB memory, and 16 GB disk
	 *  - standard-4: 4 vCPU, 12 GiB memory, and 20 GB disk
	 *  - dev: 1/16 vCPU, 256 MiB memory, and 2 GB disk (deprecated, use "lite" instead)
	 *  - standard: 1 vCPU, 4 GiB memory, and 4 GB disk (deprecated, use "standard-1" instead)
	 *
	 * Customers on an enterprise plan have the additional option to set custom limits.
	 *
	 * @optional
	 * @default "dev"
	 */
	instance_type?:
		| "dev"
		| "basic"
		| "standard"
		| "lite"
		| "standard-1"
		| "standard-2"
		| "standard-3"
		| "standard-4"
		| {
				/** @defaults to 0.0625 (1/16 vCPU) */
				vcpu?: number;

				/** @defaults to 256 MiB */
				memory_mib?: number;

				/** @defaults to 2 GB */
				disk_mb?: number;
		  };

	ssh?: {
		/**
		 * If enabled, those with write access to a container will be able to SSH into it through Wrangler.
		 * @default false
		 */
		enabled: boolean;
		/**
		 * Port that the SSH service is running on
		 * @defaults to 22
		 */
		port?: number;
	};

	/**
	 * @deprecated Use `ssh` instead.
	 * @hidden
	 */
	wrangler_ssh?: {
		enabled: boolean;
		port?: number;
	};

	/**
	 * SSH public keys to put in the container's authorized_keys file.
	 */
	authorized_keys?: { name: string; public_key: string }[];

	/**
	 * Trusted user CA keys to put in the container's trusted_user_ca_keys file.
	 */
	trusted_user_ca_keys?: { name?: string; public_key: string }[];

	/**
	 * @deprecated Use top level `containers` fields instead.
	 * `configuration.image` should be `image`
	 * limits should be set via `instance_type`
	 * @hidden
	 */
	configuration?: {
		image?: string;
		// not used when deploying container with wrangler deploy
		labels?: { name: string; value: string }[];
		// not used when deploying container with wrangler deploy
		secrets?: { name: string; type: "env"; secret: string }[];
		disk?: { size_mb: number };
		vcpu?: number;
		memory_mib?: number;
	};

	/**
	 * Scheduling constraints for container placement.
	 */
	constraints?: {
		/**
		 * Limit container placement to specific geographic regions.
		 */
		regions?: (
			| "ENAM"
			| "WNAM"
			| "EEUR"
			| "WEUR"
			| "APAC"
			| "SAM"
			| "ME"
			| "OC"
			| "AFR"
		)[];
		/**
		 * Restrict containers to compliance boundaries.
		 */
		jurisdiction?: "eu" | "fedramp" | "us";
		/**
		 * @hidden
		 */
		cities?: string[];
		/**
		 * @deprecated Use `tiers` instead
		 * @hidden
		 */
		tier?: number;
		/**
		 * @hidden
		 */
		tiers?: number[];
	};

	/**
	 * Scheduling affinities
	 * @hidden
	 */
	affinities?: {
		colocation?: "datacenter";
		hardware_generation?: "highest-overall-performance";
	};

	// not used when deploying container with wrangler deploy
	/**
	 * @deprecated use the `class_name` field instead.
	 * @hidden
	 */
	durable_objects?: {
		namespace_id: string;
	};

	/**
	 * Configures what percentage of instances should be updated at each step of a rollout.
	 * You can specify this as a single number, or an array of numbers.
	 *
	 * If this is a single number, each step will progress by that percentage.
	 * The options are 5, 10, 20, 25, 50 or 100.
	 *
	 * If this is an array, each step specifies the cumulative rollout progress.
	 * The final step must be 100.
	 *
	 * This can be overridden adhoc by deploying with the `--containers-rollout=immediate` flag,
	 * which will roll out to 100% of instances in one step.
	 *
	 * @optional
	 * @default [10,100]
	 * */
	rollout_step_percentage?: number | number[];

	/**
	 * How a rollout should be created. It supports the following modes:
	 *  - full_auto: The container application will be rolled out fully automatically.
	 *  - none: The container application won't have a roll out or update.
	 *  - manual: The container application will be rollout fully by manually actioning progress steps.
	 * @optional
	 * @default "full_auto"
	 * @hidden
	 */
	rollout_kind?: "full_auto" | "none" | "full_manual";

	/**
	 * Configures the grace period (in seconds) for active instances before being shutdown during a rollout.
	 * @optional
	 * @default 0
	 */
	rollout_active_grace_period?: number;

	/**
	 * Directly passed to the API without wrangler-side validation or transformation.
	 * @hidden
	 */
	unsafe?: Record<string, unknown>;
};

/**
 * Configuration in wrangler for Durable Object Migrations
 */
export type DurableObjectMigration = {
	/** A unique identifier for this migration. */
	tag: string;
	/** The new Durable Objects being defined. */
	new_classes?: string[];
	/** The new SQLite Durable Objects being defined. */
	new_sqlite_classes?: string[];
	/** The Durable Objects being renamed. */
	renamed_classes?: {
		from: string;
		to: string;
	}[];
	/** The Durable Objects being transferred from another Worker. */
	transferred_classes?: {
		from: string;
		from_script: string;
		to: string;
	}[];
	/** The Durable Objects being removed. */
	deleted_classes?: string[];
};

/**
 * Storage backend for a declarative Durable Object export. See
 * {@link DurableObjectExport}.
 */
export type DurableObjectExportStorage = "sqlite" | "legacy-kv";

/**
 * A single declarative Durable Object export entry in the `exports` config
 * map. `type` is reserved for the export kind. `state` carries the Durable
 * Object lifecycle and defaults to `"created"` (live) when omitted.
 *
 * Mutually exclusive with {@link DurableObjectMigration} at the config-
 * validation boundary.
 *
 *  - `created` (default, live): `storage` is required.
 *  - `deleted` (tombstone): retire a provisioned namespace whose class has
 *    been removed from code.
 *  - `renamed` (tombstone): rewrite a provisioned namespace's class name to
 *    `renamed_to`. The target name must also appear as a live (state
 *    `"created"`) `durable-object` entry in the same map.
 *  - `transferred` (tombstone): hand ownership of the namespace to another
 *    script in the same account (`transferred_to`). Two-phase commit;
 *    the target must first deploy an `expecting-transfer` entry naming this
 *    script via `transfer_from`.
 *  - `expecting-transfer` (live): receiving side of a two-phase transfer;
 *    `storage` and `transfer_from` are both required.
 *
 * The live states may additionally attach a container via `container`, which
 * names an entry in the top-level `containers` array. Tombstones cannot.
 */
export type DurableObjectExport =
	| {
			type: "durable-object";
			state?: "created";
			storage: DurableObjectExportStorage;
			/**
			 * Attach a container to this Durable Object. Must match the `name` of an
			 * entry in the top-level `containers` array, and requires
			 * `storage: "sqlite"`.
			 *
			 * @optional
			 */
			container?: string;
	  }
	| { type: "durable-object"; state: "deleted" }
	| { type: "durable-object"; state: "renamed"; renamed_to: string }
	| {
			type: "durable-object";
			state: "transferred";
			transferred_to: string;
	  }
	| {
			type: "durable-object";
			state: "expecting-transfer";
			storage: DurableObjectExportStorage;
			transfer_from: string;
			/**
			 * Attach a container to this Durable Object. Must match the `name` of an
			 * entry in the top-level `containers` array, and requires
			 * `storage: "sqlite"`.
			 *
			 * @optional
			 */
			container?: string;
	  };

export interface WorkerEntrypointExport {
	type: "worker";
	cache?: {
		/** Whether cache is enabled for this entrypoint. */
		enabled: boolean;
	};
}

/**
 * A single declarative Workflow export entry in the `exports` config map. The
 * map key is the exported class name (the class extending `WorkflowEntrypoint`);
 * `name` is the workflow's stable identity, used for instance and storage
 * namespacing, and is required. The remaining settings match the ones accepted
 * by `workflows` bindings.
 */
export interface WorkflowExport extends Pick<
	WorkflowBinding,
	"limits" | "concurrency" | "schedules" | "default_retention" | "jurisdiction"
> {
	type: "workflow";
	name: string;
}

export type ConfiguredExport =
	| DurableObjectExport
	| WorkerEntrypointExport
	| WorkflowExport;

/**
 * The declarative `exports` map keyed by export name. Durable Object exports
 * are mutually exclusive with `migrations` at the wrangler config layer.
 */
export type Exports = Record<string, ConfiguredExport>;

/**
 * The `EnvironmentInheritable` interface declares all the configuration fields for an environment
 * that can be inherited (and overridden) from the top-level environment.
 */
interface EnvironmentInheritable {
	/**
	 * The name of your Worker. Alphanumeric + dashes only.
	 *
	 * @inheritable
	 */
	name: string | undefined;

	/**
	 * This is the ID of the account associated with your zone.
	 * You might have more than one account, so make sure to use
	 * the ID of the account associated with the zone/route you
	 * provide, if you provide one. It can also be specified through
	 * the CLOUDFLARE_ACCOUNT_ID environment variable.
	 *
	 * @inheritable
	 */
	account_id: string | undefined;

	/**
	 * A date in the form yyyy-mm-dd, which will be used to determine
	 * which version of the Workers runtime is used.
	 *
	 * More details at https://developers.cloudflare.com/workers/configuration/compatibility-dates
	 *
	 * @inheritable
	 */
	compatibility_date: string | undefined;

	/**
	 * A list of flags that enable features from upcoming features of
	 * the Workers runtime, usually used together with compatibility_date.
	 *
	 * More details at https://developers.cloudflare.com/workers/configuration/compatibility-flags/
	 *
	 * @default []
	 * @inheritable
	 */
	compatibility_flags: string[];

	/**
	 * The entrypoint/path to the JavaScript file that will be executed.
	 *
	 * @inheritable
	 */
	main: string | undefined;

	/**
	 * If true then Wrangler will traverse the file tree below `base_dir`;
	 * Any files that match `rules` will be included in the deployed Worker.
	 * Defaults to true if `no_bundle` is true, otherwise false.
	 *
	 * @inheritable
	 */
	find_additional_modules: boolean | undefined;

	/**
	 * Determines whether Wrangler will preserve bundled file names.
	 * Defaults to false.
	 * If left unset, files will be named using the pattern ${fileHash}-${basename},
	 * for example, `34de60b44167af5c5a709e62a4e20c4f18c9e3b6-favicon.ico`.
	 *
	 * @inheritable
	 */
	preserve_file_names: boolean | undefined;

	/**
	 * The directory in which module rules should be evaluated when including additional files into a Worker deployment.
	 * This defaults to the directory containing the `main` entry point of the Worker if not specified.
	 *
	 * @inheritable
	 */
	base_dir: string | undefined;

	// Carmen according to our tests the default is undefined
	// warning: you must force "workers_dev: true" in tests to match expected behavior
	/**
	 * Whether we use <name>.<subdomain>.workers.dev to
	 * test and deploy your Worker.
	 *
	 * Set it to a boolean to turn the workers.dev URL on or off, or to an
	 * object to set the URL (`url`) and the email address (`email`) of the
	 * Worker on workers.dev separately.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#workersdev
	 *
	 * @default true
	 * @breaking
	 * @inheritable
	 */

	workers_dev: boolean | WorkersDevSettings | undefined;

	/**
	 * Whether we use <version>-<name>.<subdomain>.workers.dev to
	 * serve Preview URLs for your Worker.
	 *
	 * @default false
	 * @inheritable
	 */
	preview_urls: boolean | undefined;

	/**
	 * A list of routes that your Worker should be published to.
	 * Only one of `routes` or `route` is required.
	 *
	 * Only required when workers_dev is false, and there's no scheduled Worker (see `triggers`)
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#types-of-routes
	 *
	 * @inheritable
	 */
	routes: Route[] | undefined;

	/**
	 * A route that your Worker should be published to. Literally
	 * the same as routes, but only one.
	 * Only one of `routes` or `route` is required.
	 *
	 * Only required when workers_dev is false, and there's no scheduled Worker
	 *
	 * @inheritable
	 */
	route: Route | undefined;

	/**
	 * Path to a custom tsconfig
	 *
	 * @inheritable
	 */
	tsconfig: string | undefined;

	/**
	 * The function to use to replace jsx syntax.
	 *
	 * @default "React.createElement"
	 * @inheritable
	 */
	jsx_factory: string;

	/**
	 * The function to use to replace jsx fragment syntax.
	 *
	 * @default "React.Fragment"
	 * @inheritable
	 */
	jsx_fragment: string;

	/**
	 * A list of migrations that should be uploaded with your Worker.
	 *
	 * These define changes in your Durable Object declarations.
	 *
	 * More details at https://developers.cloudflare.com/workers/learning/using-durable-objects#configuring-durable-object-classes-with-migrations
	 *
	 * @default []
	 * @inheritable
	 */
	migrations: DurableObjectMigration[];

	/**
	 * Declarative exports configuration — a map of class name to export configuration.
	 *
	 * The configuration of Durable Objects via `exports` is mutually exclusive with `migrations`.
	 *
	 * @default {}
	 * @inheritable
	 */
	exports: Exports;

	/**
	 * Definitions that trigger a Worker from a schedule or a Cloudflare event.
	 *
	 * More details about cron triggers: https://developers.cloudflare.com/workers/platform/cron-triggers
	 *
	 * More details about Artifacts events: https://developers.cloudflare.com/artifacts/guides/event-subscriptions/
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#triggers
	 *
	 * @default {crons:[]}
	 * @inheritable
	 */
	triggers: {
		crons?: string[];
		events?: ArtifactsEventTrigger[];
	};

	/**
	 * Specify limits for runtime behavior.
	 * Only supported for the "standard" Usage Model
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#limits
	 *
	 * @inheritable
	 */
	limits: UserLimits | undefined;

	/**
	 * An ordered list of rules that define which modules to import,
	 * and what type to import them as. You will need to specify rules
	 * to use Text, Data, and CompiledWasm modules, or when you wish to
	 * have a .js file be treated as an ESModule instead of CommonJS.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#bundling
	 *
	 * @inheritable
	 */
	rules: Rule[];

	/**
	 * Configures a custom build step to be run by Wrangler when building your Worker.
	 *
	 * Refer to the [custom builds documentation](https://developers.cloudflare.com/workers/cli-wrangler/configuration#build)
	 * for more details.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#custom-builds
	 *
	 * @default {watch_dir:"./src"}
	 */
	build: {
		/** The command used to build your Worker. On Linux and macOS, the command is executed in the `sh` shell and the `cmd` shell for Windows. The `&&` and `||` shell operators may be used. */
		command?: string;
		/** The directory in which the command is executed. */
		cwd?: string;
		/** The directory to watch for changes while using wrangler dev, defaults to the current working directory */
		watch_dir?: string | string[];
	};

	/**
	 * Skip internal build steps and directly deploy script
	 * @inheritable
	 */
	no_bundle: boolean | undefined;

	/**
	 * Minify the script before uploading.
	 * @inheritable
	 */
	minify: boolean | undefined;

	/**
	 * Set the `name` property to the original name for functions and classes renamed during minification.
	 *
	 * See https://esbuild.github.io/api/#keep-names
	 *
	 * @default true
	 * @inheritable
	 */
	keep_names: boolean | undefined;

	/**
	 * Designates this Worker as an internal-only "first-party" Worker.
	 *
	 * @inheritable
	 */
	first_party_worker: boolean | undefined;

	/**
	 * List of bindings that you will send to logfwdr
	 *
	 * @default {bindings:[]}
	 * @inheritable
	 */
	logfwdr: {
		bindings: {
			/** The binding name used to refer to logfwdr */
			name: string;
			/** The destination for this logged message */
			destination: string;
		}[];
	};

	/**
	 * Send Trace Events from this Worker to Workers Logpush.
	 *
	 * This will not configure a corresponding Logpush job automatically.
	 *
	 * For more information about Workers Logpush, see:
	 * https://blog.cloudflare.com/logpush-for-workers/
	 *
	 * @inheritable
	 */
	logpush: boolean | undefined;

	/**
	 * Include source maps when uploading this worker.
	 *
	 * When unset, `wrangler deploy`, `wrangler versions upload`,
	 * `wrangler preview` and `wrangler build --experimental-cf-build-output`
	 * include source maps only if the Worker enables `observability` (logs,
	 * traces or Issues), and skip any that can't be resolved rather than
	 * failing the upload.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#source-maps
	 *
	 * @inheritable
	 */
	upload_source_maps: boolean | undefined;

	/**
	 * Specify how the Worker should be located to minimize round-trip time.
	 *
	 * More details: https://developers.cloudflare.com/workers/platform/smart-placement/
	 *
	 * @inheritable
	 */
	placement:
		| { mode: "off" | "smart"; hint?: string }
		| { mode?: "targeted"; region: string }
		| { mode?: "targeted"; host: string }
		| { mode?: "targeted"; hostname: string }
		| undefined;

	/**
	 * Specify the directory of static assets to deploy/serve
	 *
	 * More details at https://developers.cloudflare.com/workers/frameworks/
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#assets
	 *
	 * @inheritable
	 */
	assets: Assets | undefined;

	/**
	 * Specify the observability behavior of the Worker.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#observability
	 *
	 * @inheritable
	 */
	observability: Observability | undefined;

	/**
	 * Specify the Cloudflare Access authentication behavior of the Worker.
	 *
	 * @inheritable
	 */
	access: Access | undefined;

	/**
	 * Specify the cache behavior of the Worker.
	 *
	 * @inheritable
	 */
	cache: CacheOptions | undefined;

	/**
	 * Specify the compliance region mode of the Worker.
	 *
	 * Although if the user does not specify a compliance region, the default is `public`,
	 * it can be set to `undefined` in configuration to delegate to the CLOUDFLARE_COMPLIANCE_REGION environment variable.
	 */
	compliance_region: "public" | "fedramp_high" | undefined;

	/**
	 * Configuration for Python modules.
	 *
	 * @inheritable
	 */
	python_modules: {
		/**
		 * A list of glob patterns to exclude files from the python_modules directory when bundling.
		 *
		 * Patterns are relative to the python_modules directory and use glob syntax.
		 *
		 * @default ["**\*.pyc"]
		 */
		exclude: string[];
	};

	/**
	 * Configuration for Worker Previews.
	 *
	 * Previews are branches of your Worker's main instance used to test features
	 * in development outside of production. This block defines the settings
	 * used when creating Preview deployments via `wrangler preview`.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#previews
	 *
	 * @inheritable
	 */
	previews: PreviewsConfig | undefined;
}

export type DurableObjectBindings = {
	/** The name of the binding used to refer to the Durable Object */
	name: string;
	/** The exported class name of the Durable Object */
	class_name: string;
	/** The script where the Durable Object is defined (if it's external to this Worker) */
	script_name?: string;
	/** The service environment of the script_name to bind to */
	environment?: string;
}[];

export type DurableObjectCodeUpdateStrategy = {
	/** How Durable Object code updates should be applied. */
	mode: "immediate" | "deferred";
	/**
	 * Maximum time, in seconds, to wait for Durable Objects to hibernate.
	 * Defaults to 300 (5 minutes) and cannot exceed 86400 (24 hours).
	 * @minimum 0
	 * @maximum 86400
	 * @multipleOf 0.001
	 * @default 300
	 */
	max_delay?: number;
};

export type DurableObjectsConfig = {
	bindings: DurableObjectBindings;
	code_update_strategy?: DurableObjectCodeUpdateStrategy;
};

export type RawDurableObjectsConfig = Omit<DurableObjectsConfig, "bindings"> & {
	bindings?: DurableObjectBindings;
};

export const ARTIFACTS_EVENT_TYPES = [
	"cf.artifacts.repo.created",
	"cf.artifacts.repo.deleted",
	"cf.artifacts.repo.forked",
	"cf.artifacts.repo.imported",
	"cf.artifacts.repo.pushed",
	"cf.artifacts.repo.cloned",
	"cf.artifacts.repo.fetched",
	"cf.artifacts.repo.token.created",
	"cf.artifacts.repo.token.revoked",
] as const;

export type ArtifactsEventType = (typeof ARTIFACTS_EVENT_TYPES)[number];

export type ArtifactsEventTrigger = {
	type: ArtifactsEventType;
	filter?: {
		namespace?: string;
		repo_name?: string;
	};
	targets: {
		type: "workflow";
		workflow_name: string;
	}[];
};

export const WORKFLOW_JURISDICTIONS = ["eu", "fedramp", "us"] as const;

export type WorkflowJurisdiction = (typeof WORKFLOW_JURISDICTIONS)[number];

export type WorkflowBinding = {
	/** The name of the binding used to refer to the Workflow */
	binding: string;
	/** The name of the Workflow */
	name: string;
	/** The exported class name of the Workflow */
	class_name: string;
	/** The script where the Workflow is defined (if it's external to this Worker) */
	script_name?: string;
	/** Optional limits for the Workflow */
	limits?: {
		/** Maximum number of steps a Workflow instance can execute */
		steps?: number;
	};
	/** Optional concurrency configuration for the Workflow */
	concurrency?: {
		/** Maximum number of Workflow instances that can run concurrently */
		limit?: number;
	};
	/** Optional cron schedule(s) for automatically triggering workflow instances */
	schedules?: string | string[];
	/**
	 * Optional default retention for instances of this Workflow, applied when an instance does not
	 * set its own retention. Accepts milliseconds or a duration string such as `"3 days"`, and is
	 * validated by the Workflows API at deploy time.
	 */
	default_retention?: {
		/** How long to retain instances that completed successfully or were terminated */
		success_retention?: number | string;
		/** How long to retain errored instances */
		error_retention?: number | string;
	};
	/**
	 * Optional jurisdiction that the Workflow's instances run and store their data in. It is set
	 * when the Workflow is created and cannot be changed afterwards.
	 */
	jurisdiction?: WorkflowJurisdiction;
};

type ConnectHandlerConfigBase = {
	/** The port to listen on. */
	port: number;
	/** The address to bind to. Defaults to `127.0.0.1`. */
	address?: string;
};

type TcpConnectHandlerConfig = ConnectHandlerConfigBase & { protocol: "tcp" };

type UdpConnectHandlerConfig = ConnectHandlerConfigBase & {
	protocol: "udp";
	/** The idle timeout in milliseconds after which a peer flow is closed. */
	idle_timeout_ms?: number;
	/** The maximum number of pending datagram bytes per peer flow. */
	max_pending_bytes?: number;
};

type ConnectHandlerConfig = TcpConnectHandlerConfig | UdpConnectHandlerConfig;

/**
 * The `EnvironmentNonInheritable` interface declares all the configuration fields for an environment
 * that cannot be inherited from the top-level environment, and must be defined specifically.
 *
 * If any of these fields are defined at the top-level then they should also be specifically defined
 * for each named environment.
 */
export interface EnvironmentNonInheritable {
	/**
	 * A map of values to substitute when deploying your Worker.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default {}
	 * @nonInheritable
	 */
	define: Record<string, string>;
	/**
	 * A map of environment variables to set when deploying your Worker.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#environment-variables
	 *
	 * @default {}
	 * @nonInheritable
	 */
	vars: Record<string, string | Json>;

	/**
	 * Secrets configuration.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#secrets-configuration-property
	 *
	 * @nonInheritable
	 */
	secrets?: {
		/**
		 * List of secret names that are required by your Worker.
		 * When defined, this property:
		 * - Replaces .dev.vars/.env/process.env inference for type generation
		 * - Enables local dev validation with warnings for missing secrets
		 */
		required?: string[];
	};

	/**
	 * Durable Object bindings and code update strategy for your Worker.
	 *
	 * For more information about Durable Objects, see the documentation at
	 * https://developers.cloudflare.com/workers/learning/using-durable-objects
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#durable-objects
	 *
	 * @default {bindings:[]}
	 * @nonInheritable
	 */
	durable_objects: DurableObjectsConfig;

	/**
	 * A list of workflows that your Worker should be bound to.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	workflows: WorkflowBinding[];

	/**
	 * Cloudchamber configuration
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default {}
	 * @nonInheritable
	 */
	cloudchamber: CloudchamberConfig;

	/**
	 * Container related configuration
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	containers?: ContainerApp[];

	/**
	 * These specify any Workers KV Namespaces you want to
	 * access from inside your Worker.
	 *
	 * To learn more about KV Namespaces,
	 * see the documentation at https://developers.cloudflare.com/workers/learning/how-kv-works
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#kv-namespaces
	 *
	 * @default []
	 * @nonInheritable
	 */
	kv_namespaces: {
		/** The binding name used to refer to the KV Namespace */
		binding: string;
		/** The ID of the KV namespace */
		id?: string;
		/** The ID of the KV namespace used during `wrangler dev` */
		preview_id?: string;
		/** Whether the KV namespace should be remote or not in local development */
		remote?: boolean;
	}[];

	/**
	 * These specify bindings to send email from inside your Worker.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#email-bindings
	 *
	 * @default []
	 * @nonInheritable
	 */
	send_email: {
		/** The binding name used to refer to the this binding */
		name: string;
		/** If this binding should be restricted to a specific verified address */
		destination_address?: string;
		/** If this binding should be restricted to a set of verified addresses */
		allowed_destination_addresses?: string[];
		/** If this binding should be restricted to a set of sender addresses */
		allowed_sender_addresses?: string[];
		/** Whether the binding should be remote or not in local development */
		remote?: boolean;
	}[];

	/**
	 * Specifies Queues that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#queues
	 *
	 * @default {consumers:[],producers:[]}
	 * @nonInheritable
	 */
	queues: {
		/** Producer bindings */
		producers?: {
			/** The binding name used to refer to the Queue in the Worker. */
			binding: string;

			/** The name of this Queue. */
			queue?: string;

			/** The number of seconds to wait before delivering a message */
			delivery_delay?: number;

			/** Whether the Queue producer should be remote or not in local development */
			remote?: boolean;
		}[];

		/** Consumer configuration */
		consumers?: {
			/** The name of the queue from which this consumer should consume. */
			queue: string;

			/** The consumer type. Only "worker" is supported in wrangler config. Default is "worker". */
			type?: "worker";

			/** The maximum number of messages per batch */
			max_batch_size?: number;

			/** The maximum number of seconds to wait to fill a batch with messages. */
			max_batch_timeout?: number;

			/** The maximum number of retries for each message. */
			max_retries?: number;

			/** The queue to send messages that failed to be consumed. */
			dead_letter_queue?: string;

			/** The maximum number of concurrent consumer Worker invocations. Leaving this unset will allow your consumer to scale to the maximum concurrency needed to keep up with the message backlog. */
			max_concurrency?: number | null;

			/** The number of milliseconds to wait for pulled messages to become visible again */
			visibility_timeout_ms?: number;

			/** The number of seconds to wait before retrying a message */
			retry_delay?: number;
		}[];
	};

	/**
	 * Specifies raw sockets that this Worker should listen on.
	 * Each entry opens a listening socket on the
	 * given port that delivers incoming connections directly to the Worker's
	 * `connect(socket, env, ctx)` handler.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	connect: ConnectHandlerConfig[];

	/**
	 * Specifies R2 buckets that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#r2-buckets
	 *
	 * @default []
	 * @nonInheritable
	 */
	r2_buckets: {
		/** The binding name used to refer to the R2 bucket in the Worker. */
		binding: string;
		/** The name of this R2 bucket at the edge. */
		bucket_name?: string;
		/** The preview name of this R2 bucket at the edge. */
		preview_bucket_name?: string;
		/** The jurisdiction that the bucket exists in. Default if not present. */
		jurisdiction?: string;
		/** Whether the R2 bucket should be remote or not in local development */
		remote?: boolean;
		/** Settings that only apply to local development */
		local_dev?: {
			/**
			 * EXPERIMENTAL: AWS SigV4 credentials for the local S3-compatible
			 * endpoint. When set, the bucket is served at
			 * `/cdn-cgi/local/r2/s3/<bucket-name>` during local development.
			 * Ignored when the bucket runs remotely.
			 */
			experimental_s3_credentials?: LocalS3Credentials;
		};
	}[];

	/**
	 * Specifies D1 databases that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#d1-databases
	 *
	 * @default []
	 * @nonInheritable
	 */
	d1_databases: {
		/** The binding name used to refer to the D1 database in the Worker. */
		binding: string;
		/** The name of this D1 database. */
		database_name?: string;
		/** The UUID of this D1 database (not required). */
		database_id?: string;
		/** The jurisdiction where an automatically provisioned D1 database will be created. */
		jurisdiction?: string;
		/** The UUID of this D1 database for Wrangler Dev (if specified). */
		preview_database_id?: string;
		/** The name of the migrations table for this D1 database (defaults to 'd1_migrations'). */
		migrations_table?: string;
		/** The path to the directory of migrations for this D1 database (defaults to './migrations'). */
		migrations_dir?: string;
		/**
		 * A glob pattern (relative to the Wrangler config file) used to discover
		 * migration files for this D1 database. Defaults to `${migrations_dir}/*.sql`
		 * if not specified.
		 *
		 * Use this to opt in to nested layouts such as `migrations/*\/migration.sql`
		 * (as produced by some ORMs).
		 *
		 * When `migrations_pattern` is set, `migrations_dir` must also be set, and
		 * `migrations_pattern` must start with `${migrations_dir}/`. This keeps the
		 * relationship between the two settings explicit and lets Wrangler record
		 * each migration's name in the migrations table as a path relative to
		 * `migrations_dir`.
		 */
		migrations_pattern?: string;
		/** Internal use only. */
		database_internal_env?: string;
		/** Whether the D1 database should be remote or not in local development */
		remote?: boolean;
	}[];

	/**
	 * Specifies Vectorize indexes that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#vectorize-indexes
	 *
	 * @default []
	 * @nonInheritable
	 */
	vectorize: {
		/** The binding name used to refer to the Vectorize index in the Worker. */
		binding: string;
		/** The name of the index. */
		index_name: string;
		/** Whether the Vectorize index should be remote or not in local development */
		remote?: boolean;
	}[];

	/**
	 * Specifies AI Search namespace bindings that are bound to this Worker environment.
	 * Each binding is scoped to a namespace and allows dynamic instance CRUD within it.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	ai_search_namespaces: {
		/** The binding name used to refer to the AI Search namespace in the Worker. */
		binding: string;
		/** The user-chosen namespace name. Must exist in Cloudflare at deploy time. */
		namespace: string;
		/** Whether the AI Search namespace binding should be remote in local development */
		remote?: boolean;
	}[];

	/**
	 * Specifies AI Search instance bindings that are bound to this Worker environment.
	 * Each binding is bound directly to a single pre-existing instance within the "default" namespace.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	ai_search: {
		/** The binding name used to refer to the AI Search instance in the Worker. */
		binding: string;
		/** The user-chosen instance name. Must exist in Cloudflare at deploy time. */
		instance_name: string;
		/** Whether the AI Search instance binding should be remote in local development */
		remote?: boolean;
	}[];

	/**
	 * Specifies Agent Memory namespace bindings that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	agent_memory: {
		/** The binding name used to refer to the Agent Memory namespace in the Worker. */
		binding: string;
		/** The user-chosen namespace name. Must exist in Cloudflare at deploy time. */
		namespace: string;
		/** Whether the Agent Memory binding should be remote in local development */
		remote?: boolean;
	}[];

	/**
	 * Specifies Hyperdrive configs that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#hyperdrive
	 *
	 * @default []
	 * @nonInheritable
	 */
	hyperdrive: {
		/** The binding name used to refer to the project in the Worker. */
		binding: string;
		/** The id of the database. */
		id: string;
		/** The local database connection string for `wrangler dev` */
		localConnectionString?: string;
		/**
		 * Connect to the deployed Hyperdrive configuration during local development
		 * instead of a local database.
		 */
		remote?: boolean;
	}[];

	/**
	 * Specifies service bindings (Worker-to-Worker) that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#service-bindings
	 *
	 * @default []
	 * @nonInheritable
	 */
	services:
		| {
				/** The binding name used to refer to the bound service. */
				binding: string;
				/**
				 * The name of the service.
				 * To bind to a worker in a specific environment,
				 * you should use the format `<worker_name>-<environment_name>`.
				 */
				service: string;
				/**
				 * @hidden
				 * @deprecated you should use `service: <worker_name>-<environment_name>` instead.
				 * This refers to the deprecated concept of 'service environments'.
				 * The environment of the service (e.g. production, staging, etc).
				 */
				environment?: string;
				/** Optionally, the entrypoint (named export) of the service to bind to. */
				entrypoint?: string;
				/** Optional properties that will be made available to the service via ctx.props. */
				props?: Record<string, unknown>;
				/** Whether the service binding should be remote or not in local development */
				remote?: boolean;
		  }[]
		| undefined;

	/**
	 * Specifies analytics engine datasets that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#analytics-engine-datasets
	 *
	 * @default []
	 * @nonInheritable
	 */
	analytics_engine_datasets: {
		/** The binding name used to refer to the dataset in the Worker. */
		binding: string;
		/** The name of this dataset to write to. */
		dataset?: string;
		/** Whether the dataset should be remote or not in local development */
		remote?: boolean;
	}[];

	/**
	 * A browser that will be usable from the Worker.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#browser-rendering
	 *
	 * @default {}
	 * @nonInheritable
	 */
	browser:
		| {
				binding: string;
				/** Whether the Browser binding should be remote or not in local development */
				remote?: boolean;
		  }
		| undefined;

	/**
	 * An Analytics SQL binding.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default {}
	 * @nonInheritable
	 */
	analytics:
		| {
				binding: string;
				/** Whether the binding should connect to the remote service during local development. */
				remote?: boolean;
		  }
		| undefined;

	/**
	 * Binding to the AI project.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#workers-ai
	 *
	 * @default {}
	 * @nonInheritable
	 */
	ai:
		| {
				binding: string;
				staging?: boolean;
				/** Whether the AI binding should be remote or not in local development */
				remote?: boolean;
		  }
		| undefined;

	/**
	 * Binding to Cloudflare Images, and configuration for Images URL transformations
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#images
	 *
	 * @default {}
	 * @nonInheritable
	 */
	images:
		| {
				binding?: string;
				/** Whether the Images binding should be remote or not in local development */
				remote?: boolean;
				/** Controls `/cdn-cgi/image/` URL transformations for requests served by this Worker */
				url_transformations?: {
					/** Whether URL transformations are enabled for this Worker */
					enabled: boolean;
					/**
					 * Origins that images may be fetched from, e.g. `"images.example.com"`,
					 * `"*.example.com"` or `"images.example.com/uploads/"`, without the protocol.
					 * When set, only these origins are allowed; the Worker's own zone isn't implied.
					 * Use `["*"]` to allow any origin, which is less secure as anyone can then
					 * use this Worker to transform images from any site. At most 10 entries.
					 */
					allowed_origins?: string[];
				};
		  }
		| undefined;

	/**
	 * Binding to Cloudflare Media Transformations
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default {}
	 * @nonInheritable
	 */
	media:
		| {
				binding: string;
				/** Whether the Media binding should be remote or not */
				remote?: boolean;
		  }
		| undefined;

	/**
	 * Binding that sends OpenTelemetry (OTLP) traces from the Worker to Observability.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default {}
	 * @nonInheritable
	 */
	otlp:
		| {
				/** The binding name used to refer to the OTLP binding in the Worker. */
				binding: string;
				/** OTLP has no local simulator. Set to `true` to send traces to Observability during local development. */
				remote?: boolean;
		  }
		| undefined;

	/**
	 * Binding to Cloudflare Stream
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default {}
	 * @nonInheritable
	 */
	stream:
		| {
				binding: string;
				/** Whether the Stream binding should be remote or not in local development */
				remote?: boolean;
		  }
		| undefined;

	/**
	 * Binding to the Worker Version's metadata
	 */
	version_metadata:
		| {
				binding: string;
		  }
		| undefined;

	/**
	 * "Unsafe" tables for features that aren't directly supported by wrangler.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default {}
	 * @nonInheritable
	 */
	unsafe: {
		/**
		 * A set of bindings that should be put into a Worker's upload metadata without changes. These
		 * can be used to implement bindings for features that haven't released and aren't supported
		 * directly by wrangler or miniflare.
		 */
		bindings?: UnsafeBinding[];

		/**
		 * Arbitrary key/value pairs that will be included in the uploaded metadata.  Values specified
		 * here will always be applied to metadata last, so can add new or override existing fields.
		 */
		metadata?: {
			[key: string]: unknown;
		};
		/**
		 * Used for internal capnp uploads for the Workers runtime
		 */
		capnp?:
			| {
					base_path: string;
					source_schemas: string[];
					compiled_schema?: never;
			  }
			| {
					base_path?: never;
					source_schemas?: never;
					compiled_schema: string;
			  };
	};

	/**
	 * Specifies a list of mTLS certificates that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#mtls-certificates
	 *
	 * @default []
	 * @nonInheritable
	 */
	mtls_certificates: {
		/** The binding name used to refer to the certificate in the Worker */
		binding: string;
		/** The uuid of the uploaded mTLS certificate */
		certificate_id: string;
		/** Whether the mtls fetcher should be remote or not in local development */
		remote?: boolean;
	}[];

	/**
	 * Specifies a list of Tail Workers that are bound to this Worker environment
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	tail_consumers?: TailConsumer[];

	/**
	 * Specifies a list of Streaming Tail Workers that are bound to this Worker environment
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	streaming_tail_consumers?: StreamingTailConsumer[];

	/**
	 * Specifies namespace bindings that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * For reference, see https://developers.cloudflare.com/workers/wrangler/configuration/#dispatch-namespace-bindings-workers-for-platforms
	 *
	 * @default []
	 * @nonInheritable
	 */
	dispatch_namespaces: {
		/** The binding name used to refer to the bound service. */
		binding: string;
		/** The namespace to bind to. */
		namespace?: string;
		/** Details about the outbound Worker which will handle outbound requests from your namespace */
		outbound?: DispatchNamespaceOutbound;
		/** Whether the Dispatch Namespace should be remote or not in local development */
		remote?: boolean;
	}[];

	/**
	 * Specifies list of Pipelines bound to this Worker environment
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	pipelines: {
		/** The binding name used to refer to the bound service. */
		binding: string;
		/** Id of the Stream to bind */
		stream?: string;
		/**
		 * Id of the Stream to bind
		 * @deprecated Use `stream` instead.
		 */
		pipeline?: string;
		/** Whether the pipeline should be remote or not in local development */
		remote?: boolean;
	}[];

	/**
	 * K2 producer bindings. Create streams using the Dashboard or API.
	 *
	 * This field must be specified separately in each named environment.
	 * @default []
	 * @nonInheritable
	 */
	k2: {
		/** The binding name exposed on the Worker's env object. */
		binding: string;
		/** The ID of the K2 stream. */
		stream: string;
		/** Always uses the real stream in development. Set true to suppress the usage warning; false is unsupported. */
		remote?: boolean;
	}[];

	/**
	 * Specifies Secret Store bindings that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	secrets_store_secrets: {
		/** The binding name used to refer to the bound service. */
		binding: string;

		/** Id of the secret store */
		store_id: string;

		/** Name of the secret */
		secret_name: string;
	}[];

	/**
	 * Specifies Artifacts bindings that are bound to this Worker environment.
	 * Artifacts provides git-compatible file storage on Cloudflare Workers.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	artifacts: {
		/** The binding name used to refer to the Artifacts instance. */
		binding: string;

		/** The namespace to use. */
		namespace: string;

		/** Whether to use the remote Artifacts service in local dev. */
		remote?: boolean;
	}[];

	/**
	 * **DO NOT USE**. Hello World Binding Config to serve as an explanatory example.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	unsafe_hello_world: {
		/** The binding name used to refer to the bound service. */
		binding: string;

		/** Whether the timer is enabled */
		enable_timer?: boolean;
	}[];

	/**
	 * Specifies Flagship feature flag bindings that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	flagship: {
		/** The binding name used to refer to the bound Flagship service. */
		binding: string;

		/** The Flagship app ID to bind to. */
		app_id?: string;

		/** Set to `true` to evaluate flags against the remote Flagship app during local dev, instead of the local simulator. */
		remote?: boolean;
	}[];

	/**
	 * Specifies RealtimeKit app bindings that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	realtimekit: {
		/** The binding name used to refer to the bound RealtimeKit app. */
		binding: string;

		/** The ID of the RealtimeKit app to bind to. */
		app_id: string;

		/** RealtimeKit has no local simulator. Set to `true` to use the remote RealtimeKit app during local dev. */
		remote?: boolean;
	}[];

	/**
	 * Specifies rate limit bindings that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	ratelimits: {
		/** The binding name used to refer to the rate limiter in the Worker. */
		name: string;
		/** The namespace ID for this rate limiter. */
		namespace_id: string;
		/** Simple rate limiting configuration. */
		simple: {
			/** The maximum number of requests allowed in the time period. */
			limit: number;
			/** The time period in seconds (10 for ten seconds, 60 for one minute). */
			period: 10 | 60;
		};
		/**
		 * `"global"` counts requests across all Cloudflare locations.
		 * When omitted, requests are counted per location.
		 */
		scope?: "global";
	}[];

	/**
	 * Specifies Worker Loader bindings that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	worker_loaders: {
		/** The binding name used to refer to the Worker Loader in the Worker. */
		binding: string;
	}[];

	/**
	 * Specifies VPC services that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	vpc_services: {
		/** The binding name used to refer to the VPC service in the Worker. */
		binding: string;
		/** The service ID of the VPC connectivity service. */
		service_id: string;
		/** Whether the VPC service is remote or not */
		remote?: boolean;
	}[];

	/**
	 * Specifies VPC networks that are bound to this Worker environment.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	vpc_networks: (
		| {
				/** The binding name used to refer to the VPC network in the Worker. */
				binding: string;
				/** The tunnel ID of the Cloudflare Tunnel to route traffic through. Mutually exclusive with network_id. */
				tunnel_id: string;
				/** Whether the VPC network is remote or not */
				remote?: boolean;
		  }
		| {
				/** The binding name used to refer to the VPC network in the Worker. */
				binding: string;
				/** The network ID to route traffic through. Mutually exclusive with tunnel_id. */
				network_id: string;
				/** Whether the VPC network is remote or not */
				remote?: boolean;
		  }
	)[];

	/**
	 * Specifies OIDC token bindings. Each one issues short-lived OpenID Connect
	 * tokens for this Worker's identity, for a single audience.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	oidc_tokens: {
		/** The binding name used to refer to the OIDC token binding in the Worker. */
		binding: string;
		/** The `aud` claim of every token the binding issues: 1 to 2048 printable ASCII characters, with no whitespace. */
		audience: string;
		/** The JWS algorithm that signs the tokens. Defaults to ES256; use RS256 for verifiers that only accept RS256. */
		alg?: "ES256" | "RS256";
		/**
		 * Whether the binding signs real tokens in local development, through a remote dev session of
		 * the deployed Worker. Their subject is `worker:<script tag>:dev`, which a trust policy that
		 * matches `worker:<script tag>` exactly refuses. The Worker must already be deployed.
		 */
		remote?: boolean;
	}[];

	/**
	 * Specifies federated credential bindings. Each one authenticates the
	 * Worker's requests to AWS, Google Cloud, Anthropic or OpenAI with
	 * short-lived credentials that the Worker never holds.
	 *
	 * NOTE: This field is not automatically inherited from the top level environment,
	 * and so must be specified in every named environment.
	 *
	 * @default []
	 * @nonInheritable
	 */
	federated_credentials: FederatedCredential[];
}

/** A federated credential binding: one per provider, chosen by `provider`. */
export type FederatedCredential =
	| AwsFederatedCredential
	| GcpFederatedCredential
	| AnthropicFederatedCredential
	| OpenAiFederatedCredential;

/** The providers a federated credential binding can authenticate to. */
export type FederatedCredentialProvider = FederatedCredential["provider"];

/** Each provider's fields, besides `binding`, `provider` and `audience`. */
export const FEDERATED_CREDENTIAL_FIELDS: Record<
	FederatedCredentialProvider,
	{ required: string[]; optional: string[] }
> = {
	aws: { required: ["role_arn", "region"], optional: [] },
	gcp: {
		required: ["workload_identity_provider"],
		optional: ["service_account", "scopes", "subject", "target_url"],
	},
	anthropic: {
		required: ["organization_id", "federation_rule_id"],
		optional: ["service_account_id", "workspace_id"],
	},
	openai: {
		required: ["identity_provider_id", "service_account_id"],
		optional: [],
	},
};

interface FederatedCredentialBase {
	/** The binding name used to refer to the federated credential binding in the Worker. */
	binding: string;
	/** The `aud` claim of the OIDC token the binding exchanges. Defaults to the provider's usual audience. */
	audience?: string;
	/**
	 * Whether the binding gets real credentials in local development, through a remote dev session of
	 * the deployed Worker. It exchanges a token whose subject is `worker:<script tag>:dev`, which a
	 * trust policy that matches `worker:<script tag>` exactly refuses. The Worker must already be deployed.
	 */
	remote?: boolean;
}

/** Signs requests to AWS with the session of an IAM role. */
export interface AwsFederatedCredential extends FederatedCredentialBase {
	provider: "aws";
	/** The IAM role to assume, such as `arn:aws:iam::123456789012:role/orders-worker`. */
	role_arn: string;
	/** The AWS region of the STS endpoint that the role is assumed in, such as `us-east-1`. */
	region: string;
}

/** Sends requests to Google APIs with a federated, service account, or delegated access token, or to one private Cloud Run service with an ID token. */
export interface GcpFederatedCredential extends FederatedCredentialBase {
	provider: "gcp";
	/** The workload identity pool provider that trusts the Worker. */
	workload_identity_provider: string;
	/** The service account to impersonate. Without it, requests use the federated token directly. */
	service_account?: string;
	/** The OAuth scopes of the access token. Defaults to `https://www.googleapis.com/auth/cloud-platform`; required with `subject`. */
	scopes?: string[];
	/** The Google Workspace user to act as through domain-wide delegation. Requires `service_account` and `scopes`. */
	subject?: string;
	/** The private Cloud Run service URL to call with the service account's ID token, such as `https://orders-123456789012.us-central1.run.app`. Requires `service_account`; excludes `scopes` and `subject`. */
	target_url?: string;
}

/** Sends requests to the Claude API with an access token from a federation rule. */
export interface AnthropicFederatedCredential extends FederatedCredentialBase {
	provider: "anthropic";
	/** The Anthropic organization's ID, a UUID. */
	organization_id: string;
	/** The federation rule that trusts the Worker. */
	federation_rule_id: string;
	/** The service account that the rule targets. */
	service_account_id?: string;
	/** The workspace to use, required when the rule covers several. */
	workspace_id?: string;
}

/** Sends requests to the OpenAI API with an access token for a service account. */
export interface OpenAiFederatedCredential extends FederatedCredentialBase {
	provider: "openai";
	/** The OpenAI workload identity provider that trusts the Worker. */
	identity_provider_id: string;
	/** The OpenAI service account to act as. */
	service_account_id: string;
}

/**
 * The raw environment configuration that we read from the config file.
 *
 * All the properties are optional, and will be replaced with defaults in the configuration that
 * is used in the rest of the codebase.
 */
export type RawEnvironment = Partial<Omit<Environment, "durable_objects">> & {
	durable_objects?: RawDurableObjectsConfig;
};

/**
 * A bundling resolver rule, defining the modules type for paths that match the specified globs.
 */
export type Rule = {
	type: ConfigModuleRuleType;
	globs: string[];
	fallthrough?: boolean;
};

/**
 * The possible types for a `Rule`.
 */
export type ConfigModuleRuleType =
	| "ESModule"
	| "CommonJS"
	| "CompiledWasm"
	| "Text"
	| "Data"
	| "PythonModule"
	| "PythonRequirement";

/**
 * The rules applied after a Worker's own `rules`, so these modules can be
 * imported without configuring them.
 */
export const DEFAULT_MODULE_RULES: Rule[] = [
	{ type: "Text", globs: ["**/*.txt", "**/*.html", "**/*.sql"] },
	{ type: "Data", globs: ["**/*.bin"] },
	{ type: "CompiledWasm", globs: ["**/*.wasm", "**/*.wasm?module"] },
];

export type TailConsumer = {
	/** The name of the service tail events will be forwarded to. */
	service: string;
	/** (Optional) The environment of the service. */
	environment?: string;
};

export type StreamingTailConsumer = {
	/** The name of the service streaming tail events will be forwarded to. */
	service: string;
};

export interface DispatchNamespaceOutbound {
	/** Name of the service handling the outbound requests */
	service: string;
	/** (Optional) Name of the environment handling the outbound requests. */
	environment?: string;
	/** (Optional) List of parameter names, for sending context from your dispatch Worker to the outbound handler */
	parameters?: string[];
}

export interface UserLimits {
	/** Maximum allowed CPU time for a Worker's invocation in milliseconds */
	cpu_ms?: number;
	/** Maximum allowed number of fetch requests that a Worker's invocation can execute */
	subrequests?: number;
}

export type Assets = {
	/** Absolute path to assets directory */
	directory?: string;
	/** Name of `env` binding property in the User Worker. */
	binding?: string;
	/** How to handle HTML requests. */
	html_handling?:
		| "auto-trailing-slash"
		| "force-trailing-slash"
		| "drop-trailing-slash"
		| "none";
	/** How to handle requests that do not match an asset. */
	not_found_handling?: "single-page-application" | "404-page" | "none";
	/**
	 * The public URL prefix under which the application is served, e.g. `/subpath/`.
	 */
	base_path?: string;
	/**
	 * Matches will be routed to the User Worker, and matches to negative rules will go to the Asset Worker.
	 *
	 * Can also be `true`, indicating that every request should be routed to the User Worker.
	 */
	run_worker_first?: string[] | boolean;
};

export interface Observability {
	/** If observability is enabled for this Worker */
	enabled?: boolean;
	/** The sampling rate */
	head_sampling_rate?: number;
	/**
	 * Whether query strings are removed from request URLs in logs and traces.
	 *
	 * @default false
	 */
	redact_query_string?: boolean;
	/** Real-time Issues settings for this Worker. */
	issues?: {
		/** Whether real-time Issues are enabled. */
		enabled?: boolean;
	};
	logs?: {
		enabled?: boolean;
		/** The sampling rate */
		head_sampling_rate?: number;
		/** Set to false to disable invocation logs */
		invocation_logs?: boolean;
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
		/** The sampling rate */
		head_sampling_rate?: number;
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
}

export interface Access {
	/** Local dev simulation of Cloudflare Access authentication */
	dev?: {
		/** The Access application audience tag (aud) */
		aud: string;
		/** Mock identity object returned by ctx.access.getIdentity() */
		identity?: Record<string, unknown>;
	};
}

export interface CacheOptions {
	/** If cache is enabled for this Worker */
	enabled: boolean;
	/** Whether cached assets may be reused across Worker versions. */
	cross_version_cache?: boolean;
}

export type DockerConfiguration = {
	/** Socket used by miniflare to communicate with Docker */
	socketPath: string;
	/** Docker image name for the container egress interceptor sidecar */
	containerEgressInterceptorImage?: string;
};

export type ContainerEngine =
	| {
			localDocker: DockerConfiguration;
	  }
	| string;

/**
 * Configuration for Worker Previews.
 *
 * This defines the settings used when creating Preview deployments.
 * Previews are branches of your Worker's main instance used to test features
 * during feature development outside of production.
 *
 * The `previews` block contains any intentionally divergent configuration intended solely for Previews, including:
 * - All non-inheritable properties (environment variables and bindings like KV, D1, R2, etc.)
 * - Select inheritable properties: `logpush`, `observability`, `limits`, `placement`, `cache`
 *
 * @inheritable
 */
export interface PreviewsConfig
	extends
		Partial<Omit<EnvironmentNonInheritable, "durable_objects" | "images">>,
		Partial<
			Pick<
				EnvironmentInheritable,
				"logpush" | "observability" | "limits" | "placement" | "cache"
			>
		> {
	durable_objects?: { bindings: DurableObjectBindings };
	/** Binding to Cloudflare Images. `url_transformations` is not supported in previews. */
	images?: {
		binding: string;
		/** Whether the Images binding should be remote or not in local development */
		remote?: boolean;
	};
}
