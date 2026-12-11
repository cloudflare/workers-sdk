// ═══════════════════════════════════════════════════════════════════════════
// EXPORTS API
// Named types and helper factories for declaring exports.
// ═══════════════════════════════════════════════════════════════════════════

import type { ContainerDefinition } from "./definition";
import type { ArtifactsEventSubscription } from "./workflow-events";

/**
 * The [storage backend](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#storage-backends)
 * of a Durable Object class. Only `"sqlite"` storage supports a Container.
 */
export type DurableObjectStorageOptions<
	TContainer extends ContainerDefinition | undefined =
		| ContainerDefinition
		| undefined,
> =
	| {
			/** The SQLite storage backend, recommended for new classes. */
			storage: "sqlite";
			/**
			 * The Container application to attach to the Durable Object, from
			 * `defineContainer()`.
			 */
			container?: TContainer;
	  }
	| {
			/** The key-value storage backend, for namespaces that already use it. */
			storage: "legacy-kv";
	  };

export type DurableObjectCreatedExportOptions<
	TContainer extends ContainerDefinition | undefined =
		| ContainerDefinition
		| undefined,
> = {
	/**
	 * The lifecycle state of the class.
	 *
	 * @default "created"
	 */
	state?: "created";
} & DurableObjectStorageOptions<TContainer>;

export interface DurableObjectDeletedExportOptions {
	/** The lifecycle state of the class. */
	state: "deleted";
}

export interface DurableObjectRenamedExportOptions {
	/** The lifecycle state of the class. */
	state: "renamed";
	/** The new name of the class, which must have a live entry in `exports`. */
	renamedTo: string;
}

export interface DurableObjectTransferredExportOptions {
	/** The lifecycle state of the class. */
	state: "transferred";
	/** The name of the Worker to transfer the namespace to. */
	transferredTo: string;
}

export type DurableObjectExpectingTransferExportOptions<
	TContainer extends ContainerDefinition | undefined =
		| ContainerDefinition
		| undefined,
> = {
	/** The lifecycle state of the class. */
	state: "expecting-transfer";
	/** The name of the Worker to transfer the namespace from. */
	transferFrom: string;
} & DurableObjectStorageOptions<TContainer>;

// A type intersection rather than an `interface ... extends`, because the
// options are a union over `storage` and an interface cannot extend a union.
/**
 * A [Durable Object](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#define-a-durable-object-class)
 * class that the Worker exports.
 */
export type DurableObjectCreatedExport<
	TContainer extends ContainerDefinition | undefined =
		| ContainerDefinition
		| undefined,
> = DurableObjectCreatedExportOptions<TContainer> & { type: "durable-object" };

/**
 * A deleted Durable Object class, whose namespace and data are
 * [permanently deleted](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#delete-a-durable-object-class).
 */
export interface DurableObjectDeletedExport extends DurableObjectDeletedExportOptions {
	type: "durable-object";
}

/**
 * A Durable Object class
 * [renamed](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#rename-a-durable-object-class)
 * to the live class named by `renamedTo`.
 */
export interface DurableObjectRenamedExport extends DurableObjectRenamedExportOptions {
	type: "durable-object";
}

/**
 * A Durable Object class whose namespace is
 * [transferred](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#transfer-a-durable-object-class-between-workers)
 * to another Worker in the same account. The other Worker must first deploy an
 * `"expecting-transfer"` entry.
 */
export interface DurableObjectTransferredExport extends DurableObjectTransferredExportOptions {
	type: "durable-object";
}

/**
 * A Durable Object class that
 * [receives](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#transfer-a-durable-object-class-between-workers)
 * a namespace from another Worker. It becomes a live class when the other
 * Worker deploys its `"transferred"` entry.
 */
export type DurableObjectExpectingTransferExport<
	TContainer extends ContainerDefinition | undefined =
		| ContainerDefinition
		| undefined,
> = DurableObjectExpectingTransferExportOptions<TContainer> & {
	type: "durable-object";
};

export type DurableObjectExportOptions =
	| DurableObjectCreatedExportOptions
	| DurableObjectDeletedExportOptions
	| DurableObjectRenamedExportOptions
	| DurableObjectTransferredExportOptions
	| DurableObjectExpectingTransferExportOptions;

type DurableObjectExports =
	| DurableObjectCreatedExport
	| DurableObjectDeletedExport
	| DurableObjectRenamedExport
	| DurableObjectTransferredExport
	| DurableObjectExpectingTransferExport;

export interface WorkerEntrypointExportOptions {
	/**
	 * [Workers Cache](https://developers.cloudflare.com/workers/cache/configuration/#per-entrypoint-caching)
	 * settings for the entrypoint, which override the Worker's `cache` settings.
	 */
	cache?: {
		/** Whether caching is enabled. */
		enabled: boolean;
	};
}

/**
 * An [entrypoint](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/#named-entrypoints)
 * that the Worker exports, either the default export or a `WorkerEntrypoint`
 * class.
 */
export interface WorkerEntrypointExport extends WorkerEntrypointExportOptions {
	type: "worker";
}

export const WORKFLOW_JURISDICTIONS = ["eu", "fedramp", "us"] as const;

export interface WorkflowExportOptions {
	/**
	 * The [Artifacts events](https://developers.cloudflare.com/artifacts/guides/event-subscriptions/)
	 * that start instances of the Workflow.
	 */
	events?: ArtifactsEventSubscription[];
	/** The name of the Workflow. */
	name: string;
	/** Limits for instances of the Workflow. */
	limits?: {
		/**
		 * The maximum number of
		 * [steps](https://developers.cloudflare.com/workflows/build/workers-api/#workflow-step-limits)
		 * that an instance can run.
		 */
		steps?: number;
	};
	/** Concurrency settings for the Workflow. */
	concurrency?: {
		/**
		 * The maximum number of instances that can
		 * [run at the same time](https://developers.cloudflare.com/workflows/build/concurrency-limits/#per-workflow-concurrency-limits).
		 */
		limit?: number;
	};
	/**
	 * [Cron schedules](https://developers.cloudflare.com/workflows/build/trigger-workflows/#schedule-a-workflow-directly)
	 * that start instances of the Workflow.
	 */
	schedules?: string | string[];
	/**
	 * The [default retention](https://developers.cloudflare.com/workflows/build/workers-api/#default-instance-retention)
	 * for instances of the Workflow, used when an instance does not set its own.
	 * Values are milliseconds or a duration string, such as `"3 days"`.
	 */
	defaultRetention?: {
		/**
		 * The retention period for instances that completed successfully or were
		 * terminated.
		 */
		successRetention?: number | string;
		/** The retention period for instances that errored. */
		errorRetention?: number | string;
	};
	/**
	 * The [jurisdiction](https://developers.cloudflare.com/workflows/reference/data-location/)
	 * that the Workflow's instances run and store data in. It cannot be changed
	 * after the Workflow is created.
	 */
	jurisdiction?: (typeof WORKFLOW_JURISDICTIONS)[number];
}

/**
 * A [Workflow](https://developers.cloudflare.com/workflows/build/workers-api/#declare-workflows-in-exports)
 * that the Worker exports. The export must be a class that extends
 * `WorkflowEntrypoint`.
 */
export interface WorkflowExport extends WorkflowExportOptions {
	type: "workflow";
}

/** The methods of the `exports` builder. */
export interface Exports {
	/**
	 * A [Durable Object](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#define-a-durable-object-class)
	 * class that the Worker exports.
	 */
	durableObject<TContainer extends ContainerDefinition | undefined = undefined>(
		options: DurableObjectCreatedExportOptions<TContainer>
	): DurableObjectCreatedExport<TContainer>;
	/**
	 * A deleted Durable Object class, whose namespace and data are
	 * [permanently deleted](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#delete-a-durable-object-class).
	 */
	durableObject(
		options: DurableObjectDeletedExportOptions
	): DurableObjectDeletedExport;
	/**
	 * A Durable Object class
	 * [renamed](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#rename-a-durable-object-class)
	 * to the live class named by `renamedTo`.
	 */
	durableObject(
		options: DurableObjectRenamedExportOptions
	): DurableObjectRenamedExport;
	/**
	 * A Durable Object class whose namespace is
	 * [transferred](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#transfer-a-durable-object-class-between-workers)
	 * to another Worker in the same account. The other Worker must first deploy
	 * an `"expecting-transfer"` entry.
	 */
	durableObject(
		options: DurableObjectTransferredExportOptions
	): DurableObjectTransferredExport;
	/**
	 * A Durable Object class that
	 * [receives](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#transfer-a-durable-object-class-between-workers)
	 * a namespace from another Worker. It becomes a live class when the other
	 * Worker deploys its `"transferred"` entry.
	 */
	durableObject<TContainer extends ContainerDefinition | undefined = undefined>(
		options: DurableObjectExpectingTransferExportOptions<TContainer>
	): DurableObjectExpectingTransferExport<TContainer>;
	// Fallback overload. TypeScript only reaches this when none of the precise
	// overloads above match, and it reports the last overload's error. Typing the
	// parameter as the full discriminated union means the reported error keys off
	// `state` and flags the offending property directly (e.g. "'storage' does not
	// exist in type 'DurableObjectRenamedExportOptions'"), rather than the
	// confusing "'renamed' is not assignable to 'expecting-transfer'" you get when
	// the last precise overload happens to be the storage-bearing one. Valid calls
	// still resolve to a precise overload above, preserving the literal return
	// types that downstream inference (e.g. `InferDurableNamespaces`) relies on.
	durableObject(options: DurableObjectExportOptions): DurableObjectExports;

	/**
	 * An [entrypoint](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/#named-entrypoints)
	 * that the Worker exports, either the default export or a `WorkerEntrypoint`
	 * class.
	 */
	worker(options?: WorkerEntrypointExportOptions): WorkerEntrypointExport;

	/**
	 * A [Workflow](https://developers.cloudflare.com/workflows/build/workers-api/#declare-workflows-in-exports)
	 * that the Worker exports. The export must be a class that extends
	 * `WorkflowEntrypoint`.
	 */
	workflow(options: WorkflowExportOptions): WorkflowExport;
}

function durableObject<
	TContainer extends ContainerDefinition | undefined = undefined,
>(
	options: DurableObjectCreatedExportOptions<TContainer>
): DurableObjectCreatedExport<TContainer>;
function durableObject(
	options: DurableObjectDeletedExportOptions
): DurableObjectDeletedExport;
function durableObject(
	options: DurableObjectRenamedExportOptions
): DurableObjectRenamedExport;
function durableObject(
	options: DurableObjectTransferredExportOptions
): DurableObjectTransferredExport;
function durableObject<
	TContainer extends ContainerDefinition | undefined = undefined,
>(
	options: DurableObjectExpectingTransferExportOptions<TContainer>
): DurableObjectExpectingTransferExport<TContainer>;
// Fallback overload; see the matching comment in the `Exports` interface for why
// this union-typed signature exists.
function durableObject(
	options: DurableObjectExportOptions
): DurableObjectExports;
function durableObject(
	options: DurableObjectExportOptions
): DurableObjectExports {
	return { type: "durable-object", ...options };
}

function worker(
	options: WorkerEntrypointExportOptions = {}
): WorkerEntrypointExport {
	return { type: "worker", ...options };
}

function workflow(options: WorkflowExportOptions): WorkflowExport {
	return { type: "workflow", ...options };
}

/**
 * The builder for a Worker's `exports`. Refer to
 * [Declare exports](https://developers.cloudflare.com/cf/projects/cloudflare-config/#declare-exports).
 *
 * @example
 * ```ts
 * import { defineConfig, exports } from "cf/config";
 * import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
 *
 * export default defineConfig({
 *   worker: {
 *     name: "my-worker",
 *     compatibilityDate: "2026-12-01",
 *     entrypoint,
 *     exports: {
 *       default: exports.worker({ cache: { enabled: true } }),
 *       Counter: exports.durableObject({ storage: "sqlite" }),
 *       OldCounter: exports.durableObject({ state: "deleted" }),
 *       MyWorkflow: exports.workflow({ name: "my-workflow" }),
 *     },
 *   },
 * });
 * ```
 */
export const exports: Exports = {
	durableObject,
	worker,
	workflow,
};
