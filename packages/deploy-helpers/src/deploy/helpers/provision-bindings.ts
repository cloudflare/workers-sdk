import assert from "node:assert";
import { quoteShellArgs } from "@cloudflare/cli-shared-helpers/command";
import {
	APIError,
	INHERIT_SYMBOL,
	isNonInteractiveOrCI,
	printBindings,
	UserError,
} from "@cloudflare/workers-utils";
import {
	experimental_patchConfig,
	experimental_readRawConfig,
	PatchConfigError,
} from "@cloudflare/workers-utils/config";
import dedent from "ts-dedent";
import {
	fetchListResult,
	fetchPagedListResult,
	fetchResult,
	logger,
	prompt,
	select,
} from "../../shared/context";
import type { QueueResponse } from "../../triggers/queue-consumers";
import type {
	Binding,
	CfAgentMemory,
	CfAISearchNamespace,
	CfD1Database,
	CfDispatchNamespace,
	CfFlagship,
	CfKvNamespace,
	CfR2Bucket,
	ComplianceConfig,
	StartDevWorkerInput,
	WorkerMetadataBinding,
} from "@cloudflare/workers-utils";
import type { Config, RawConfig } from "@cloudflare/workers-utils/config";

export type Settings = {
	bindings: Array<WorkerMetadataBinding>;
};

type DatabaseCreationResult = {
	uuid: string;
	name: string;
};

type ConcreteDatabase = {
	uuid: string;
	name: string;
};

type DatabaseInfo = {
	uuid: string;
	name: string;
	jurisdiction?: string;
};

type R2BucketInfo = {
	name: string;
	creation_date: string;
	location?: string;
	storage_class?: string;
};

type AISearchNamespace = {
	name: string;
};

type AgentMemoryNamespace = {
	id: string;
	name: string;
	account_id: string;
	created_at: string;
	updated_at: string;
};

type KVNamespaceInfo = {
	id: string;
	title: string;
	supports_url_encoding?: boolean;
};

type DispatchNamespaceInfo = {
	namespace_id: string;
	namespace_name: string;
};

type FlagshipAppInfo = {
	id: string;
	name: string;
};

type QueueProducer = NonNullable<
	NonNullable<RawConfig["queues"]>["producers"]
>[number];

abstract class ProvisionResourceHandler<
	T extends WorkerMetadataBinding["type"],
	B extends ProvisionableBinding,
> {
	constructor(
		public type: T,
		public bindingName: string,
		public binding: B,
		public idField: keyof B,
		public complianceConfig: ComplianceConfig,
		public accountId: string
	) {}

	// Does this resource already exist in the currently deployed version of the Worker?
	// If it does, that means we can inherit from it.
	abstract canInherit(
		settings: Settings | undefined
	): boolean | Promise<boolean>;

	inherit(): void {
		// @ts-expect-error idField is a key of this.binding
		this.binding[this.idField] = INHERIT_SYMBOL;
	}
	connect(id: string): void {
		// @ts-expect-error idField is a key of this.binding
		this.binding[this.idField] = id;
	}
	/** Returns the resource identifier, or undefined if it is empty or inherited. */
	getResolvedIdentifier(): string | undefined {
		const identifier = this.binding[this.idField];
		return typeof identifier === "string" && identifier.length > 0
			? identifier
			: undefined;
	}

	hasConfiguredResourceIdentifier(): boolean {
		const id = this.binding[this.idField];
		return (typeof id === "string" && id.length > 0) || this.name !== undefined;
	}

	abstract create(name: string): Promise<string>;

	abstract get name(): string | undefined;

	async provision(name: string): Promise<void> {
		const id = await this.create(name);
		this.connect(id);
	}

	// This binding is fully specified and can't/shouldn't be provisioned.
	// This is usually when it has an id (e.g. D1 `database_id`).
	isFullySpecified(): boolean {
		return false;
	}

	// Does this binding need to be provisioned?
	// Some bindings are not fully specified, but don't need provisioning
	// (e.g. R2 binding, with a bucket_name that already exists).
	async isConnectedToExistingResource(): Promise<boolean | string> {
		return false;
	}

	// Should this resource be provisioned?
	async shouldProvision(settings: Settings | undefined) {
		// If the resource is fully specified, don't provision.
		if (!this.isFullySpecified()) {
			// If we can inherit, do that and don't provision.
			if (await this.canInherit(settings)) {
				this.inherit();
			} else {
				// If the resource is connected to a remote resource that _exists_
				// (see comments on the individual functions for why this is different to isFullySpecified()).
				const connected = await this.isConnectedToExistingResource();
				if (connected) {
					if (typeof connected === "string") {
						// Basically a special case for D1: the resource is specified by name in config
						// and exists, but needs to be specified by ID for the first deploy to work.
						this.connect(connected);
					}
					return false;
				}
				return true;
			}
		}
		return false;
	}
}

class R2Handler extends ProvisionResourceHandler<
	"r2_bucket",
	Extract<Binding, { type: "r2_bucket" }>
> {
	get name(): string | undefined {
		return this.binding.bucket_name as string;
	}

	async create(name: string) {
		await createR2Bucket(
			this.complianceConfig,
			this.accountId,
			name,
			undefined,
			this.binding.jurisdiction
		);
		return name;
	}
	constructor(
		bindingName: string,
		binding: Extract<Binding, { type: "r2_bucket" }>,
		complianceConfig: ComplianceConfig,
		accountId: string
	) {
		super(
			"r2_bucket",
			bindingName,
			binding,
			"bucket_name",
			complianceConfig,
			accountId
		);
	}

	/**
	 * Inheriting an R2 binding replaces the id property (bucket_name for R2) with the inheritance symbol.
	 * This works when deploying (and is appropriate for all other binding types), but it means that the
	 * bucket_name for an R2 bucket is not displayed when deploying. As such, only use the inheritance symbol
	 * if the R2 binding has no `bucket_name`.
	 */
	override inherit(): void {
		this.binding.bucket_name ??= INHERIT_SYMBOL;
	}

	/**
	 * R2 bindings can be inherited if the binding name and jurisdiction match.
	 * Additionally, if the user has specified a bucket_name in config, make sure that matches.
	 */
	canInherit(settings: Settings | undefined): boolean {
		return !!settings?.bindings.find(
			(existing) =>
				existing.type === this.type &&
				existing.name === this.bindingName &&
				existing.jurisdiction === this.binding.jurisdiction &&
				(this.binding.bucket_name
					? this.binding.bucket_name === existing.bucket_name
					: true)
		);
	}
	async isConnectedToExistingResource(): Promise<boolean> {
		assert(typeof this.binding.bucket_name !== "symbol");

		// If the user hasn't specified a bucket_name in config, we always provision.
		if (!this.binding.bucket_name) {
			return false;
		}
		try {
			await getR2Bucket(
				this.complianceConfig,
				this.accountId,
				this.binding.bucket_name,
				this.binding.jurisdiction
			);
			// This bucket_name exists! We don't need to provision it.
			return true;
		} catch (e) {
			if (!(e instanceof APIError && e.code === 10006)) {
				// This is an error that is not "bucket not found", so we do want to throw.
				throw e;
			}

			// This bucket_name doesn't exist, so let's provision.
			return false;
		}
	}
}

class AISearchNamespaceHandler extends ProvisionResourceHandler<
	"ai_search_namespace",
	Extract<Binding, { type: "ai_search_namespace" }>
> {
	get name(): string | undefined {
		return this.binding.namespace as string;
	}

	async create(name: string) {
		await createAISearchNamespace(this.complianceConfig, this.accountId, name);
		return name;
	}

	constructor(
		bindingName: string,
		binding: Extract<Binding, { type: "ai_search_namespace" }>,
		complianceConfig: ComplianceConfig,
		accountId: string
	) {
		super(
			"ai_search_namespace",
			bindingName,
			binding,
			"namespace",
			complianceConfig,
			accountId
		);
	}

	canInherit(settings: Settings | undefined): boolean {
		return !!settings?.bindings.find(
			(existing) =>
				existing.type === this.type &&
				existing.name === this.bindingName &&
				(this.binding.namespace
					? this.binding.namespace === existing.namespace
					: true)
		);
	}

	async isConnectedToExistingResource(): Promise<boolean> {
		assert(typeof this.binding.namespace !== "symbol");

		if (!this.binding.namespace) {
			return false;
		}

		const namespace = await getAISearchNamespace(
			this.complianceConfig,
			this.accountId,
			this.binding.namespace
		);

		return namespace !== null;
	}
}

class AgentMemoryNamespaceHandler extends ProvisionResourceHandler<
	"agent_memory",
	Extract<Binding, { type: "agent_memory" }>
> {
	get name(): string | undefined {
		return this.binding.namespace as string;
	}

	async create(name: string) {
		await createAgentMemoryNamespace(
			this.complianceConfig,
			this.accountId,
			name
		);
		return name;
	}

	constructor(
		bindingName: string,
		binding: Extract<Binding, { type: "agent_memory" }>,
		complianceConfig: ComplianceConfig,
		accountId: string
	) {
		super(
			"agent_memory",
			bindingName,
			binding,
			"namespace",
			complianceConfig,
			accountId
		);
	}

	canInherit(settings: Settings | undefined): boolean {
		return !!settings?.bindings.find(
			(existing) =>
				existing.type === this.type &&
				existing.name === this.bindingName &&
				(this.binding.namespace
					? this.binding.namespace === existing.namespace
					: true)
		);
	}

	async isConnectedToExistingResource(): Promise<boolean> {
		assert(typeof this.binding.namespace !== "symbol");

		if (!this.binding.namespace) {
			return false;
		}

		const namespace = await getAgentMemoryNamespace(
			this.complianceConfig,
			this.accountId,
			this.binding.namespace
		);

		return namespace !== null;
	}
}

class QueueHandler extends ProvisionResourceHandler<
	"queue",
	Extract<Binding, { type: "queue" }>
> {
	get name(): string | undefined {
		return this.binding.queue_name as string;
	}

	async create(name: string) {
		await fetchResult(
			this.complianceConfig,
			`/accounts/${this.accountId}/queues`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ queue_name: name }),
			}
		);
		return name;
	}

	constructor(
		bindingName: string,
		binding: Extract<Binding, { type: "queue" }>,
		complianceConfig: ComplianceConfig,
		accountId: string
	) {
		super(
			"queue",
			bindingName,
			binding,
			"queue_name",
			complianceConfig,
			accountId
		);
	}

	canInherit(settings: Settings | undefined): boolean {
		const existing = settings?.bindings.find(
			(candidate) =>
				candidate.type === this.type &&
				candidate.name === this.bindingName &&
				(this.binding.queue_name
					? this.binding.queue_name === candidate.queue_name
					: true)
		);
		if (existing?.type !== this.type) {
			return false;
		}
		if (
			this.binding.delivery_delay !== undefined ||
			this.binding.raw !== undefined
		) {
			this.connect(existing.queue_name);
			return false;
		}
		return true;
	}

	async isConnectedToExistingResource(): Promise<boolean> {
		assert(typeof this.binding.queue_name !== "symbol");
		if (!this.binding.queue_name) {
			return false;
		}
		const queues = await fetchPagedListResult<QueueResponse>(
			this.complianceConfig,
			`/accounts/${this.accountId}/queues`,
			{},
			new URLSearchParams({ name: this.binding.queue_name })
		);
		return queues.some((queue) => queue.queue_name === this.binding.queue_name);
	}
}

class DispatchNamespaceHandler extends ProvisionResourceHandler<
	"dispatch_namespace",
	Extract<Binding, { type: "dispatch_namespace" }>
> {
	get name(): string | undefined {
		return this.binding.namespace as string;
	}

	async create(name: string) {
		await fetchResult(
			this.complianceConfig,
			`/accounts/${this.accountId}/workers/dispatch/namespaces`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name }),
			}
		);
		return name;
	}

	constructor(
		bindingName: string,
		binding: Extract<Binding, { type: "dispatch_namespace" }>,
		complianceConfig: ComplianceConfig,
		accountId: string
	) {
		super(
			"dispatch_namespace",
			bindingName,
			binding,
			"namespace",
			complianceConfig,
			accountId
		);
	}

	canInherit(settings: Settings | undefined): boolean {
		const existing = settings?.bindings.find(
			(candidate) =>
				candidate.type === this.type &&
				candidate.name === this.bindingName &&
				(this.binding.namespace
					? this.binding.namespace === candidate.namespace
					: true)
		);
		if (existing?.type !== this.type) {
			return false;
		}
		if (this.binding.outbound !== undefined) {
			this.connect(existing.namespace);
			return false;
		}
		return true;
	}

	async isConnectedToExistingResource(): Promise<boolean> {
		assert(typeof this.binding.namespace !== "symbol");
		if (!this.binding.namespace) {
			return false;
		}
		const namespaces = await listDispatchNamespaces(
			this.complianceConfig,
			this.accountId
		);
		return namespaces.some(
			(namespace) => namespace.namespace_name === this.binding.namespace
		);
	}
}

class FlagshipHandler extends ProvisionResourceHandler<
	"flagship",
	Extract<Binding, { type: "flagship" }>
> {
	get name(): undefined {
		return undefined;
	}

	async create(name: string) {
		const app = await fetchResult<FlagshipAppInfo>(
			this.complianceConfig,
			`/accounts/${this.accountId}/flagship/apps`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name }),
			}
		);
		return app.id;
	}

	constructor(
		bindingName: string,
		binding: Extract<Binding, { type: "flagship" }>,
		complianceConfig: ComplianceConfig,
		accountId: string
	) {
		super(
			"flagship",
			bindingName,
			binding,
			"app_id",
			complianceConfig,
			accountId
		);
	}

	canInherit(settings: Settings | undefined): boolean {
		return !!settings?.bindings.find(
			(existing) =>
				existing.type === this.type && existing.name === this.bindingName
		);
	}

	isFullySpecified(): boolean {
		return !!this.binding.app_id;
	}
}

class KVHandler extends ProvisionResourceHandler<
	"kv_namespace",
	Extract<Binding, { type: "kv_namespace" }>
> {
	get name(): string | undefined {
		return undefined;
	}
	async create(name: string) {
		return await createKVNamespace(this.complianceConfig, this.accountId, name);
	}
	constructor(
		bindingName: string,
		binding: Extract<Binding, { type: "kv_namespace" }>,
		complianceConfig: ComplianceConfig,
		accountId: string
	) {
		super(
			"kv_namespace",
			bindingName,
			binding,
			"id",
			complianceConfig,
			accountId
		);
	}
	canInherit(settings: Settings | undefined): boolean {
		return !!settings?.bindings.find(
			(existing) =>
				existing.type === this.type && existing.name === this.bindingName
		);
	}
	isFullySpecified(): boolean {
		return !!this.binding.id;
	}
}

class D1Handler extends ProvisionResourceHandler<
	"d1",
	Extract<Binding, { type: "d1" }>
> {
	get name(): string | undefined {
		return this.binding.database_name as string;
	}
	async create(name: string) {
		const db = await createD1Database(
			this.complianceConfig,
			this.accountId,
			name,
			this.d1ListCommand,
			this.d1DeleteCommand,
			this.binding.jurisdiction
		);
		return db.uuid;
	}
	constructor(
		bindingName: string,
		binding: Extract<Binding, { type: "d1" }>,
		complianceConfig: ComplianceConfig,
		accountId: string,
		private readonly d1ListCommand: string,
		private readonly d1DeleteCommand: string
	) {
		super(
			"d1",
			bindingName,
			binding,
			"database_id",
			complianceConfig,
			accountId
		);
	}
	private throwIfJurisdictionMismatch(db: DatabaseInfo): void {
		const requestedJurisdiction = this.binding.jurisdiction;
		if (!requestedJurisdiction || requestedJurisdiction === db.jurisdiction) {
			return;
		}

		const existingJurisdiction = db.jurisdiction ?? "default";
		const matchingConfigAction = db.jurisdiction
			? `set "jurisdiction" to "${db.jurisdiction}"`
			: `remove "jurisdiction"`;
		throw new UserError(
			dedent`
				D1 database "${db.name}" (${db.uuid}) is in jurisdiction "${existingJurisdiction}", but the "${this.bindingName}" binding specifies jurisdiction "${requestedJurisdiction}".

				A D1 database's jurisdiction cannot be changed after creation. Either:
				  - ${matchingConfigAction} in your configuration to keep using this database, or
				  - set a new "database_name" for this binding so a new database is provisioned in "${requestedJurisdiction}" (then migrate your data).
			`,
			{ telemetryMessage: "d1 provision jurisdiction mismatch" }
		);
	}
	async canInherit(settings: Settings | undefined): Promise<boolean> {
		const maybeInherited = settings?.bindings.find(
			(existing) =>
				existing.type === this.type && existing.name === this.bindingName
		) as Extract<WorkerMetadataBinding, { type: "d1" }> | undefined;
		// A D1 binding with the same binding name exists is already present on the worker...
		if (maybeInherited) {
			// ...and the user hasn't specified a name or jurisdiction in their config, so we don't need to check the database metadata.
			if (!this.binding.database_name && !this.binding.jurisdiction) {
				return true;
			}

			// ...and the user HAS specified a name or jurisdiction in their config, so we need to check if the provided values
			// match the existing binding (which aren't present in settings, so we'll need to make an API call to check).
			const dbFromId = await getDatabaseInfoFromIdOrName(
				this.complianceConfig,
				this.accountId,
				maybeInherited.id
			);
			const nameMatches =
				!this.binding.database_name ||
				this.binding.database_name === dbFromId.name;
			const jurisdictionMatches =
				!this.binding.jurisdiction ||
				this.binding.jurisdiction === dbFromId.jurisdiction;
			if (nameMatches && jurisdictionMatches) {
				return true;
			}
			if (nameMatches) {
				this.throwIfJurisdictionMismatch(dbFromId);
			}
		}
		return false;
	}
	async isConnectedToExistingResource(): Promise<boolean | string> {
		assert(typeof this.binding.database_name !== "symbol");

		// If the user hasn't specified a database_name in config, we always provision.
		if (!this.binding.database_name) {
			return false;
		}
		try {
			const db = await getDatabaseInfoFromIdOrName(
				this.complianceConfig,
				this.accountId,
				this.binding.database_name
			);
			this.throwIfJurisdictionMismatch(db);

			// This database_name exists! We don't need to provision it.
			return db.uuid;
		} catch (e) {
			if (!(e instanceof APIError && e.code === 7404)) {
				// This is an error that is not "database not found", so we do want to throw.
				throw e;
			}

			// This database_name doesn't exist, so let's provision.
			return false;
		}
	}
	isFullySpecified(): boolean {
		return !!this.binding.database_id;
	}
}

type ProvisionableBinding =
	| Extract<Binding, { type: "kv_namespace" }>
	| Extract<Binding, { type: "d1" }>
	| Extract<Binding, { type: "r2_bucket" }>
	| Extract<Binding, { type: "ai_search_namespace" }>
	| Extract<Binding, { type: "agent_memory" }>
	| Extract<Binding, { type: "queue" }>
	| Extract<Binding, { type: "dispatch_namespace" }>
	| Extract<Binding, { type: "flagship" }>;

const HANDLERS = {
	kv_namespace: {
		Handler: KVHandler,
		sort: 0,
		name: "KV Namespace",
		keyDescription: "title or id",
		configField: "kv_namespaces" as const,
		load: async (complianceConfig: ComplianceConfig, accountId: string) => {
			const preExistingKV = await listKVNamespaces(
				complianceConfig,
				accountId,
				true
			);
			return preExistingKV.map((ns) => ({ title: ns.title, value: ns.id }));
		},
		toConfig: (
			bindingName: string,
			binding: Extract<Binding, { type: "kv_namespace" }>
		): CfKvNamespace => {
			const { type: _, ...rest } = binding;
			return {
				...rest,
				binding: bindingName,
			};
		},
	},
	d1: {
		Handler: D1Handler,
		sort: 1,
		name: "D1 Database",
		keyDescription: "name or id",
		configField: "d1_databases" as const,
		load: async (complianceConfig: ComplianceConfig, accountId: string) => {
			const preExisting = await listDatabases(
				complianceConfig,
				accountId,
				true,
				1000
			);
			return preExisting.map((db) => ({ title: db.name, value: db.uuid }));
		},
		toConfig: (
			bindingName: string,
			binding: Extract<Binding, { type: "d1" }>
		): CfD1Database => {
			const { type: _, ...rest } = binding;
			return {
				...rest,
				binding: bindingName,
			};
		},
	},
	r2_bucket: {
		Handler: R2Handler,
		sort: 2,
		name: "R2 Bucket",
		keyDescription: "name",
		configField: "r2_buckets" as const,
		load: async (complianceConfig: ComplianceConfig, accountId: string) => {
			const preExisting = await listR2Buckets(complianceConfig, accountId);
			return preExisting.map((bucket) => ({
				title: bucket.name,
				value: bucket.name,
			}));
		},
		toConfig: (
			bindingName: string,
			binding: Extract<Binding, { type: "r2_bucket" }>
		): CfR2Bucket => {
			const { type: _, ...rest } = binding;
			return {
				...rest,
				binding: bindingName,
			};
		},
	},
	ai_search_namespace: {
		Handler: AISearchNamespaceHandler,
		sort: 3,
		name: "AI Search Namespace",
		keyDescription: "namespace name",
		configField: "ai_search_namespaces" as const,
		load: async (_complianceConfig: ComplianceConfig, _accountId: string) => {
			// AI Search namespaces don't have a general list API in this context.
			// The provisioning system will create them if they don't exist.
			return [];
		},
		toConfig: (
			bindingName: string,
			binding: Extract<Binding, { type: "ai_search_namespace" }>
		): CfAISearchNamespace => {
			const { type: _, ...rest } = binding;
			return {
				...rest,
				binding: bindingName,
			};
		},
	},
	agent_memory: {
		Handler: AgentMemoryNamespaceHandler,
		sort: 4,
		name: "Agent Memory",
		keyDescription: "namespace name",
		configField: "agent_memory" as const,
		load: async (_complianceConfig: ComplianceConfig, _accountId: string) => {
			// `load` only populates the interactive picker in `runProvisioningFlow`
			// (the "Would you like to connect an existing X or create a new one?"
			// prompt). For agent_memory, `namespace` is required in config — so
			// `handler.name` is always set at provision time and `runProvisioningFlow`
			// goes straight to the "Resource name found in config" branch without
			// ever consulting this list. Whether or not the namespace already exists
			// is decided by `isConnectedToExistingResource()` (which hits the GET
			// /namespaces/:name endpoint), not by this list. Returning [] is
			// therefore safe and avoids an unnecessary list call at deploy time.
			return [];
		},
		toConfig: (
			bindingName: string,
			binding: Extract<Binding, { type: "agent_memory" }>
		): CfAgentMemory => {
			const { type: _, ...rest } = binding;
			return {
				...rest,
				binding: bindingName,
			};
		},
	},
	queue: {
		Handler: QueueHandler,
		sort: 5,
		name: "Queue",
		keyDescription: "name",
		configField: "queues" as const,
		load: async (complianceConfig: ComplianceConfig, accountId: string) => {
			const queues = await fetchPagedListResult<QueueResponse>(
				complianceConfig,
				`/accounts/${accountId}/queues`
			);
			return queues.map((queue) => ({
				title: queue.queue_name,
				value: queue.queue_name,
			}));
		},
		toConfig: (
			bindingName: string,
			binding: Extract<Binding, { type: "queue" }>
		): QueueProducer => ({
			binding: bindingName,
			queue:
				typeof binding.queue_name === "string" ? binding.queue_name : undefined,
			delivery_delay: binding.delivery_delay,
			remote: binding.remote,
		}),
	},
	dispatch_namespace: {
		Handler: DispatchNamespaceHandler,
		sort: 6,
		name: "Dispatch Namespace",
		keyDescription: "name",
		configField: "dispatch_namespaces" as const,
		load: async (complianceConfig: ComplianceConfig, accountId: string) => {
			const namespaces = await listDispatchNamespaces(
				complianceConfig,
				accountId
			);
			return namespaces.map((namespace) => ({
				title: namespace.namespace_name,
				value: namespace.namespace_name,
			}));
		},
		toConfig: (
			bindingName: string,
			binding: Extract<Binding, { type: "dispatch_namespace" }>
		): CfDispatchNamespace => {
			const { type: _, ...rest } = binding;
			return { ...rest, binding: bindingName };
		},
	},
	flagship: {
		Handler: FlagshipHandler,
		sort: 7,
		name: "Flagship App",
		keyDescription: "name or id",
		configField: "flagship" as const,
		load: async (complianceConfig: ComplianceConfig, accountId: string) => {
			const apps = await listFlagshipApps(complianceConfig, accountId);
			return apps.map((app) => ({ title: app.name, value: app.id }));
		},
		toConfig: (
			bindingName: string,
			binding: Extract<Binding, { type: "flagship" }>
		): CfFlagship => {
			const { type: _, ...rest } = binding;
			return { ...rest, binding: bindingName };
		},
	},
};

type RawConfigEnvironment = NonNullable<RawConfig["env"]>[string];

function getRawConfigBindings(
	config: RawConfigEnvironment,
	resourceType: keyof typeof HANDLERS
): Array<{ binding: string }> {
	if (resourceType === "queue") {
		return config.queues?.producers ?? [];
	}

	const configField = HANDLERS[resourceType].configField;
	return (config[configField] ?? []) as Array<{ binding: string }>;
}

function addBindingToPatch(
	patch: RawConfig,
	resourceType: ProvisionableBinding["type"],
	binding: Record<string, string>,
	index: number
): void {
	if (resourceType === "queue") {
		patch.queues ??= {};
		patch.queues.producers ??= [];
		patch.queues.producers[index] = binding as unknown as QueueProducer;
		return;
	}

	const configField = HANDLERS[resourceType].configField;
	patch[configField] ??= [];
	const patchBindings = patch[configField] as Array<Record<string, unknown>>;
	patchBindings[index] = binding;
}

type PendingResource = {
	binding: string;
	resourceType:
		| "kv_namespace"
		| "d1"
		| "r2_bucket"
		| "ai_search_namespace"
		| "agent_memory"
		| "queue"
		| "dispatch_namespace"
		| "flagship";
	handler:
		| KVHandler
		| D1Handler
		| R2Handler
		| AISearchNamespaceHandler
		| AgentMemoryNamespaceHandler
		| QueueHandler
		| DispatchNamespaceHandler
		| FlagshipHandler;
};

function writeProvisionedIdsToConfig(
	configPath: string,
	resources: PendingResource[],
	targetEnvironment?: string
): void {
	const { rawConfig } = experimental_readRawConfig(
		{ config: configPath },
		{ useRedirectIfAvailable: false }
	);
	const environment =
		targetEnvironment && rawConfig.env?.[targetEnvironment] !== undefined
			? targetEnvironment
			: undefined;
	const configEnvironment = environment
		? rawConfig.env?.[environment]
		: rawConfig;
	const patchEnvironment: RawConfigEnvironment = {};
	const patch: RawConfig = environment
		? { env: { [environment]: patchEnvironment } }
		: patchEnvironment;
	let hasChanges = false;

	for (const resource of resources) {
		const configBindings = getRawConfigBindings(
			configEnvironment ?? {},
			resource.resourceType
		);
		const index = configBindings.findIndex(
			(binding) => binding.binding === resource.binding
		);
		if (index === -1) {
			continue;
		}

		const identifier = resource.handler.getResolvedIdentifier();
		if (identifier === undefined) {
			continue;
		}
		const { binding: _, ...configBinding } = toConfigBinding(resource.binding, {
			type: resource.resourceType,
			[resource.handler.idField]: identifier,
		} as ProvisionableBinding);
		const identifierPatch: Record<string, string> = {};
		const existingBinding = configBindings[index] as Record<string, unknown>;
		for (const [field, value] of Object.entries(configBinding)) {
			if (typeof value === "string" && value !== existingBinding[field]) {
				identifierPatch[field] = value;
			}
		}
		if (Object.keys(identifierPatch).length === 0) {
			continue;
		}
		addBindingToPatch(
			patchEnvironment,
			resource.resourceType,
			identifierPatch,
			index
		);
		hasChanges = true;
	}

	if (hasChanges) {
		experimental_patchConfig(configPath, patch, false);
	}
}

export type ProvisionBindingsResult = {
	warnOnSkippedProvisioning: () => void;
};

function isPermissionDeniedAPIError(error: unknown): error is APIError {
	return error instanceof APIError && error.status === 403;
}

function trackSkippedProvisioning(
	skippedProvisioning: Map<keyof typeof HANDLERS, Set<string>>,
	resourceType: keyof typeof HANDLERS,
	bindingName: string
): void {
	const skippedBindingNames =
		skippedProvisioning.get(resourceType) ?? new Set<string>();
	skippedBindingNames.add(bindingName);
	skippedProvisioning.set(resourceType, skippedBindingNames);
}

function warnSkippedProvisioning(
	skippedProvisioning: Map<keyof typeof HANDLERS, Set<string>>
): void {
	if (skippedProvisioning.size === 0) {
		return;
	}

	const bindingsByResourceType = Array.from(
		skippedProvisioning,
		([type, names]) => {
			return `${getSkippedProvisioningResourceName(type)} - ${Array.from(names).join(", ")}`;
		}
	).join("\n");

	logger.warn(dedent`
		Skipping automatic provisioning for the following bindings because Wrangler does not have permission to check whether the resource exists. The deploy will continue, but may fail later if the resource does not exist:

		${bindingsByResourceType}
	`);
}

function getSkippedProvisioningResourceName(
	resourceType: keyof typeof HANDLERS
): string {
	switch (resourceType) {
		case "kv_namespace":
			return "KV";
		case "d1":
			return "D1";
		case "r2_bucket":
			return "R2";
		case "ai_search_namespace":
			return "AI Search";
		case "agent_memory":
			return "Agent Memory";
		case "queue":
			return "Queue";
		case "dispatch_namespace":
			return "Dispatch Namespace";
		case "flagship":
			return "Flagship";
	}
}

function inheritIfNoConfiguredResourceIdentifier(
	handler: PendingResource["handler"]
): void {
	if (!handler.hasConfiguredResourceIdentifier()) {
		handler.inherit();
	}
}

function isProvisionableBinding(
	binding: Binding
): binding is ProvisionableBinding {
	return binding.type in HANDLERS;
}

function createHandler(
	bindingName: string,
	binding: ProvisionableBinding,
	complianceConfig: ComplianceConfig,
	accountId: string,
	d1ListCommand: string,
	d1DeleteCommand: string
):
	| KVHandler
	| D1Handler
	| R2Handler
	| AISearchNamespaceHandler
	| AgentMemoryNamespaceHandler
	| QueueHandler
	| DispatchNamespaceHandler
	| FlagshipHandler {
	switch (binding.type) {
		case "kv_namespace":
			return new KVHandler(bindingName, binding, complianceConfig, accountId);
		case "d1":
			return new D1Handler(
				bindingName,
				binding,
				complianceConfig,
				accountId,
				d1ListCommand,
				d1DeleteCommand
			);
		case "r2_bucket":
			return new R2Handler(bindingName, binding, complianceConfig, accountId);
		case "ai_search_namespace":
			return new AISearchNamespaceHandler(
				bindingName,
				binding,
				complianceConfig,
				accountId
			);
		case "agent_memory":
			return new AgentMemoryNamespaceHandler(
				bindingName,
				binding,
				complianceConfig,
				accountId
			);
		case "queue":
			return new QueueHandler(
				bindingName,
				binding,
				complianceConfig,
				accountId
			);
		case "dispatch_namespace":
			return new DispatchNamespaceHandler(
				bindingName,
				binding,
				complianceConfig,
				accountId
			);
		case "flagship":
			return new FlagshipHandler(
				bindingName,
				binding,
				complianceConfig,
				accountId
			);
	}
}

function toConfigBinding(
	bindingName: string,
	binding: ProvisionableBinding
):
	| CfKvNamespace
	| CfR2Bucket
	| CfD1Database
	| CfAISearchNamespace
	| CfAgentMemory
	| QueueProducer
	| CfDispatchNamespace
	| CfFlagship {
	switch (binding.type) {
		case "kv_namespace":
			return HANDLERS.kv_namespace.toConfig(bindingName, binding);
		case "d1":
			return HANDLERS.d1.toConfig(bindingName, binding);
		case "r2_bucket":
			return HANDLERS.r2_bucket.toConfig(bindingName, binding);
		case "ai_search_namespace":
			return HANDLERS.ai_search_namespace.toConfig(bindingName, binding);
		case "agent_memory":
			return HANDLERS.agent_memory.toConfig(bindingName, binding);
		case "queue":
			return HANDLERS.queue.toConfig(bindingName, binding);
		case "dispatch_namespace":
			return HANDLERS.dispatch_namespace.toConfig(bindingName, binding);
		case "flagship":
			return HANDLERS.flagship.toConfig(bindingName, binding);
	}
}

async function collectPendingResources(
	complianceConfig: ComplianceConfig,
	accountId: string,
	scriptName: string,
	bindings: StartDevWorkerInput["bindings"],
	d1ListCommand: string,
	d1DeleteCommand: string
): Promise<{
	pendingResources: PendingResource[];
	resolvedResources: PendingResource[];
	skippedProvisioning: Map<keyof typeof HANDLERS, Set<string>>;
}> {
	let settings: Settings | undefined;

	try {
		settings = await getSettings(complianceConfig, accountId, scriptName);
	} catch {
		logger.debug("No settings found");
	}

	const pendingResources: PendingResource[] = [];
	const resolvedResources: PendingResource[] = [];
	const skippedProvisioning = new Map<keyof typeof HANDLERS, Set<string>>();

	for (const [bindingName, binding] of Object.entries(bindings ?? {})) {
		if (!isProvisionableBinding(binding)) {
			continue;
		}

		const handler = createHandler(
			bindingName,
			binding,
			complianceConfig,
			accountId,
			d1ListCommand,
			d1DeleteCommand
		);
		const resource: PendingResource = {
			binding: bindingName,
			resourceType: binding.type,
			handler,
		};
		const configuredIdentifier = handler.getResolvedIdentifier();

		let shouldProvision;
		try {
			shouldProvision = await handler.shouldProvision(settings);
		} catch (error) {
			if (!isPermissionDeniedAPIError(error)) {
				throw error;
			}

			inheritIfNoConfiguredResourceIdentifier(handler);
			trackSkippedProvisioning(skippedProvisioning, binding.type, bindingName);
			continue;
		}

		if (shouldProvision) {
			pendingResources.push(resource);
		} else if (
			configuredIdentifier === undefined &&
			handler.getResolvedIdentifier() !== undefined
		) {
			resolvedResources.push(resource);
		}
	}

	return {
		resolvedResources,
		pendingResources: pendingResources.sort(
			(a, b) => HANDLERS[a.resourceType].sort - HANDLERS[b.resourceType].sort
		),
		skippedProvisioning,
	};
}

export async function provisionBindings(
	bindings: StartDevWorkerInput["bindings"],
	accountId: string,
	scriptName: string,
	autoCreate: boolean,
	config: Config,
	options: {
		skipConfigWriteback?: boolean;
		d1ListCommand: string;
		d1DeleteCommand: string;
	}
): Promise<ProvisionBindingsResult> {
	const configPath = config.userConfigPath ?? config.configPath;
	const { pendingResources, resolvedResources, skippedProvisioning } =
		await collectPendingResources(
			config,
			accountId,
			scriptName,
			bindings,
			options.d1ListCommand,
			options.d1DeleteCommand
		);

	if (pendingResources.length > 0) {
		assert(
			configPath,
			"Provisioning resources is not possible without a config file"
		);

		logger.log();

		printBindings(
			Object.fromEntries(
				pendingResources.map((resource) => [
					resource.binding,
					{ type: resource.resourceType },
				])
			) as Record<string, Binding>,
			{
				log: logger.log,
				tailConsumers: config.tail_consumers,
				streamingTailConsumers: config.streaming_tail_consumers,
				provisioning: true,
			}
		);
		logger.log();

		const existingResources: Record<string, NormalisedResourceInfo[]> = {};

		for (const resource of pendingResources) {
			try {
				existingResources[resource.resourceType] ??= await HANDLERS[
					resource.resourceType
				].load(config, accountId);
			} catch (error) {
				if (!isPermissionDeniedAPIError(error)) {
					throw error;
				}

				inheritIfNoConfiguredResourceIdentifier(resource.handler);
				trackSkippedProvisioning(
					skippedProvisioning,
					resource.resourceType,
					resource.binding
				);
				continue;
			}

			await runProvisioningFlow(
				resource,
				existingResources[resource.resourceType],
				scriptName,
				autoCreate,
				options.skipConfigWriteback
			);
			resolvedResources.push(resource);
		}

		for (const [bindingName, binding] of Object.entries(bindings ?? {})) {
			if (binding.type === "queue" && typeof binding.queue_name === "string") {
				const producer = config.queues.producers?.find(
					(candidate) => candidate.binding === bindingName
				);
				if (producer) {
					producer.queue = binding.queue_name;
				}
			}
		}

		// If the user is performing an interactive deploy, write the provisioned IDs back to the config file.
		// This is not necessary, as future deploys can use inherited resources, but it can help with
		// portability of the config file, and adds robustness to bindings being renamed.
		if (options.skipConfigWriteback) {
			logger.log(
				"Your Worker was deployed with provisioned resources. You may add the resource IDs to your config file if you wish, but future deploys will continue to work even without IDs."
			);
		} else if (!isNonInteractiveOrCI()) {
			try {
				writeProvisionedIdsToConfig(
					configPath,
					resolvedResources,
					config.targetEnvironment
				);
				logger.log(
					"Your Worker was deployed with provisioned resources. We've written the IDs of these resources to your config file, which you can choose to save or discard. Either way future deploys will continue to work."
				);
			} catch (e) {
				// no-op — if the user is using TOML config we can't update it.
				if (!(e instanceof PatchConfigError)) {
					throw e;
				}
			}
			if (
				config.userConfigPath &&
				config.userConfigPath !== config.configPath
			) {
				assert(config.configPath);
				try {
					writeProvisionedIdsToConfig(config.configPath, resolvedResources);
				} catch (error) {
					if (!(error instanceof PatchConfigError)) {
						logger.warn(`Could not update the generated config: ${error}`);
					}
				}
			}
		}

		logger.log(`🎉 Resources provisioned, continuing with deployment...\n`);
	}

	return {
		warnOnSkippedProvisioning: () =>
			warnSkippedProvisioning(skippedProvisioning),
	};
}

export function getSettings(
	complianceConfig: ComplianceConfig,
	accountId: string,
	scriptName: string
) {
	return fetchResult<Settings>(
		complianceConfig,
		`/accounts/${accountId}/workers/scripts/${scriptName}/settings`
	);
}

function printDivider() {
	logger.log();
}

type NormalisedResourceInfo = {
	/** The name of the resource */
	title: string;
	/** The id of the resource */
	value: string;
};

async function runProvisioningFlow(
	item: PendingResource,
	preExisting: NormalisedResourceInfo[],
	scriptName: string,
	autoCreate: boolean,
	skipConfigWriteback = false
) {
	const NEW_OPTION_VALUE = "__WRANGLER_INTERNAL_NEW";
	const SEARCH_OPTION_VALUE = "__WRANGLER_INTERNAL_SEARCH";
	const MAX_OPTIONS = 4;
	// NB preExisting does not actually contain all resources on the account - we max out at ~30 d1 databases, ~100 kv, and ~20 r2.
	const options = preExisting.slice(0, MAX_OPTIONS - 1);
	if (options.length < preExisting.length) {
		options.push({
			title: "Other (too many to list)",
			value: SEARCH_OPTION_VALUE,
		});
	}

	const defaultName = autoProvisionedResourceName(scriptName, item.binding);
	const friendlyBindingName = HANDLERS[item.resourceType].name;
	logger.log("Provisioning", item.binding, `(${friendlyBindingName})...`);

	async function provision(name: string) {
		logger.log(`🌀 Creating new ${friendlyBindingName} "${name}"...`);
		try {
			await item.handler.provision(name);
		} catch (error) {
			if (error instanceof APIError && isResourceNameError(item, error)) {
				throw resourceNameError(
					item,
					scriptName,
					name,
					skipConfigWriteback,
					error
				);
			}
			throw error;
		}
	}

	if (item.handler.name) {
		logger.log("Resource name found in config:", item.handler.name);
		await provision(item.handler.name);
	} else if (autoCreate) {
		await provision(defaultName);
	} else {
		let action: string = NEW_OPTION_VALUE;

		if (options.length > 0) {
			action = await select(
				`Would you like to connect an existing ${friendlyBindingName} or create a new one?`,
				{
					choices: options.concat([
						{ title: "Create new", value: NEW_OPTION_VALUE },
					]),
					defaultOption: options.length,
					fallbackOption: options.length,
				}
			);
		}

		if (action === NEW_OPTION_VALUE) {
			const name = await prompt(
				`Enter a name for your new ${friendlyBindingName}`,
				{
					defaultValue: defaultName,
				}
			);
			await provision(name);
		} else if (action === SEARCH_OPTION_VALUE) {
			// Search through pre-existing resources that weren't listed.
			let foundResource: NormalisedResourceInfo | undefined;
			while (foundResource === undefined) {
				const input = await prompt(
					`Enter the ${HANDLERS[item.resourceType].keyDescription} for an existing ${friendlyBindingName}`
				);
				foundResource = preExisting.find(
					(resource) => resource.title === input || resource.value === input
				);
				if (foundResource) {
					item.handler.connect(foundResource.value);
				} else {
					logger.log(
						`No ${friendlyBindingName} with that ${HANDLERS[item.resourceType].keyDescription} "${input}" found. Please try again.`
					);
				}
			}
		} else {
			item.handler.connect(action);
		}
	}

	logger.log(`✨ ${item.binding} provisioned 🎉`);
	printDivider();
}

type ResourceWithNameError = PendingResource & {
	resourceType: Exclude<PendingResource["resourceType"], "flagship">;
};

function isResourceNameError(
	item: PendingResource,
	error: APIError
): item is ResourceWithNameError {
	switch (item.resourceType) {
		case "kv_namespace":
			return error.status === 400 && error.code === 10014;
		case "d1":
			// D1 uses this code for other database failures as well.
			return (
				error.status === 500 &&
				error.code === 7502 &&
				error.notes.some(({ text }) =>
					/\bDatabase with name '.+' already exists\b/i.test(text)
				)
			);
		case "ai_search_namespace":
			return error.status === 409 && error.code === 7064;
		case "agent_memory":
			return error.status === 409 && error.code === 10008;
		case "queue":
			return error.status === 409 && error.code === 11009;
		case "dispatch_namespace":
			// Duplicate and invalid names share the same API response.
			return error.status === 400 && error.code === 100120;
		case "r2_bucket":
			return (
				(error.status === 409 && error.code === 10004) ||
				(error.status === 500 &&
					error.code === 10001 &&
					error.notes.some(({ text }) =>
						/\bbucket\b.*\balready exists\b/i.test(text)
					))
			);
		case "flagship":
			return false;
	}
}

function resourceNameError(
	item: ResourceWithNameError,
	scriptName: string,
	name: string,
	usesBuildOutput: boolean,
	cause: APIError
): UserError {
	const { inspect, setting, create } = getResourceNameRecovery(
		item,
		name,
		usesBuildOutput
	);
	const resource = HANDLERS[item.resourceType].name;
	const resourceName = item.resourceType === "r2_bucket" ? "bucket" : resource;
	const dispatchNamespace = item.resourceType === "dispatch_namespace";
	const problem = dispatchNamespace
		? `The dispatch namespace name "${name}" is invalid or already in use.`
		: `The ${resourceName} "${name}" already exists. A previous deploy may have created it before the Worker upload failed.`;
	const inspectResource = dispatchNamespace
		? `If the namespace exists, inspect it with: ${inspect}`
		: `Inspect it with: ${inspect}`;
	const retry = usesBuildOutput
		? "Then rebuild and retry your command."
		: "Then retry your command.";
	const unusedName = dispatchNamespace
		? "name that follows the namespace naming rules"
		: item.resourceType === "r2_bucket"
			? "bucket name"
			: "name";
	const chooseResource = create
		? `If this is the resource you want, set '${setting}' on the "${item.binding}" binding in your project config to its ID. To use a new resource, create one with an unused name using ${create} and set '${setting}' to the returned ID.`
		: `If this is the ${resourceName} you want, set '${setting}' to "${name}" on the "${item.binding}" binding in your project config. Otherwise, set an unused ${unusedName}.`;

	return new UserError(
		dedent`
			Couldn't provision ${item.resourceType === "r2_bucket" ? "R2" : resource} binding "${item.binding}" for Worker "${scriptName}".
			${problem}

			${inspectResource}

			${chooseResource} ${retry}
		`,
		{
			cause,
			telemetryMessage: "deploy provision resource name error",
		}
	);
}

function getResourceNameRecovery(
	item: ResourceWithNameError,
	name: string,
	usesBuildOutput: boolean
): { inspect: string; setting: string; create?: string } {
	const target = quoteShellArgs([name]);
	switch (item.resourceType) {
		case "kv_namespace":
			return {
				inspect: usesBuildOutput
					? "cf kv namespaces list"
					: "wrangler kv namespace list",
				setting: "id",
				create: usesBuildOutput
					? "cf kv namespaces create --title <new-title>"
					: "wrangler kv namespace create <new-title>",
			};
		case "d1":
			return {
				inspect: usesBuildOutput
					? `cf d1 list --name ${target}`
					: "wrangler d1 list",
				setting: usesBuildOutput ? "name" : "database_name",
			};
		case "r2_bucket": {
			assert(item.handler instanceof R2Handler);
			const { jurisdiction } = item.handler.binding;
			const inspect = usesBuildOutput
				? `cf r2 buckets get ${target}`
				: `wrangler r2 bucket info ${target}`;
			const jurisdictionFlag = usesBuildOutput
				? "--cf-r2-jurisdiction"
				: "--jurisdiction";
			return {
				inspect: jurisdiction
					? `${inspect} ${quoteShellArgs([jurisdictionFlag, jurisdiction])}`
					: inspect,
				setting: usesBuildOutput ? "name" : "bucket_name",
			};
		}
		case "ai_search_namespace":
			return {
				inspect: `${usesBuildOutput ? "cf" : "wrangler"} ai-search namespace get ${target}`,
				setting: "namespace",
			};
		case "agent_memory":
			return {
				inspect: usesBuildOutput
					? `cf agent-memory get-namespace ${target}`
					: `wrangler agent-memory namespace get ${target}`,
				setting: "namespace",
			};
		case "queue":
			return {
				inspect: usesBuildOutput
					? "cf queues list"
					: `wrangler queues info ${target}`,
				setting: usesBuildOutput ? "name" : "queue",
			};
		case "dispatch_namespace":
			return {
				inspect: usesBuildOutput
					? `cf workers-for-platforms dispatch-namespaces get ${target}`
					: `wrangler dispatch-namespace get ${target}`,
				setting: "namespace",
			};
	}
}

/**
 * The resource name that auto-provisioning will create for a given binding.
 */
function autoProvisionedResourceName(
	scriptName: string,
	bindingName: string
): string {
	return `${scriptName}-${bindingName.toLowerCase().replaceAll("_", "-")}`;
}

/**
 * Create a new KV namespace under the given `accountId` with the given `title`.
 *
 * @returns the generated id of the created namespace.
 */
async function createKVNamespace(
	complianceConfig: ComplianceConfig,
	accountId: string,
	title: string
): Promise<string> {
	const response = await fetchResult<{ id: string }>(
		complianceConfig,
		`/accounts/${accountId}/storage/kv/namespaces`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				title,
			}),
		}
	);

	return response.id;
}

/**
 * Fetch a list of all KV namespaces under the given `accountId`.
 */
async function listKVNamespaces(
	complianceConfig: ComplianceConfig,
	accountId: string,
	limitCalls = false
): Promise<KVNamespaceInfo[]> {
	const pageSize = 100;
	let page = 1;
	const results: KVNamespaceInfo[] = [];
	while (results.length % pageSize === 0) {
		const json = await fetchResult<KVNamespaceInfo[]>(
			complianceConfig,
			`/accounts/${accountId}/storage/kv/namespaces`,
			{},
			new URLSearchParams({
				per_page: pageSize.toString(),
				order: "title",
				direction: "asc",
				page: page.toString(),
			})
		);
		page++;
		results.push(...json);
		if (limitCalls) {
			break;
		}
		if (json.length < pageSize) {
			break;
		}
	}
	return results;
}

async function listDispatchNamespaces(
	complianceConfig: ComplianceConfig,
	accountId: string
): Promise<DispatchNamespaceInfo[]> {
	return await fetchPagedListResult<DispatchNamespaceInfo>(
		complianceConfig,
		`/accounts/${accountId}/workers/dispatch/namespaces`
	);
}

async function listFlagshipApps(
	complianceConfig: ComplianceConfig,
	accountId: string
): Promise<FlagshipAppInfo[]> {
	return await fetchListResult<FlagshipAppInfo>(
		complianceConfig,
		`/accounts/${accountId}/flagship/apps`
	);
}

// Keep the D1 limit error copy below in sync with the CLI copy in
// packages/wrangler/src/d1/create.ts.
async function createD1Database(
	complianceConfig: ComplianceConfig,
	accountId: string,
	name: string,
	d1ListCommand: string,
	d1DeleteCommand: string,
	jurisdiction?: string
) {
	try {
		return await fetchResult<DatabaseCreationResult>(
			complianceConfig,
			`/accounts/${accountId}/d1/database`,
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					name,
					...(jurisdiction && { jurisdiction }),
				}),
			}
		);
	} catch (e) {
		const errorCode = (e as { code: number }).code;

		if (errorCode === 7406) {
			throw new UserError(
				renderD1DatabaseLimitError(accountId, d1ListCommand, d1DeleteCommand),
				{
					telemetryMessage: "d1 create database limit reached",
				}
			);
		}

		throw e;
	}
}

/**
 * Renders actionable guidance after D1 rejects creation at the account limit.
 *
 * @param accountId Account identifier used to construct the upgrade URL.
 * @returns Consumer-specific database listing and deletion guidance.
 */
export function renderD1DatabaseLimitError(
	accountId: string,
	d1ListCommand: string,
	d1DeleteCommand: string
): string {
	return dedent`
		You have reached the maximum number of D1 databases for your account.

		On the Workers Free plan? Upgrade to create more:
		https://dash.cloudflare.com/${accountId}/workers/plans

		Already on a paid plan? You can request a higher limit — learn more in the D1 docs:
		https://developers.cloudflare.com/d1/

		Or free up space:
		To list your existing databases, run: ${d1ListCommand}
		To delete a database, run: ${d1DeleteCommand}
	`;
}

async function listDatabases(
	complianceConfig: ComplianceConfig,
	accountId: string,
	limitCalls = false,
	pageSize = 10
): Promise<Array<ConcreteDatabase>> {
	let page = 1;
	const results = [];
	while (results.length % pageSize === 0) {
		const json: Array<ConcreteDatabase> = await fetchResult(
			complianceConfig,
			`/accounts/${accountId}/d1/database`,
			{},
			new URLSearchParams({
				per_page: pageSize.toString(),
				page: page.toString(),
			})
		);
		page++;
		results.push(...json);
		if (limitCalls && page > 3) {
			break;
		}
		if (json.length < pageSize) {
			break;
		}
	}
	return results;
}

async function getDatabaseInfoFromIdOrName(
	complianceConfig: ComplianceConfig,
	accountId: string,
	databaseIdOrName: string
): Promise<DatabaseInfo> {
	return await fetchResult<DatabaseInfo>(
		complianceConfig,
		`/accounts/${accountId}/d1/database/${databaseIdOrName}`,
		{
			headers: {
				"Content-Type": "application/json",
			},
		}
	);
}

/**
 * Fetch a list of all R2 buckets under the given `accountId`.
 */
async function listR2Buckets(
	complianceConfig: ComplianceConfig,
	accountId: string,
	jurisdiction?: string
): Promise<R2BucketInfo[]> {
	const headers: Record<string, string> = {};
	if (jurisdiction !== undefined) {
		headers["cf-r2-jurisdiction"] = jurisdiction;
	}
	const results = await fetchResult<{
		buckets: R2BucketInfo[];
	}>(complianceConfig, `/accounts/${accountId}/r2/buckets`, { headers });
	return results.buckets;
}

async function getR2Bucket(
	complianceConfig: ComplianceConfig,
	accountId: string,
	bucketName: string,
	jurisdiction?: string
): Promise<R2BucketInfo> {
	const headers: Record<string, string> = {};
	if (jurisdiction !== undefined) {
		headers["cf-r2-jurisdiction"] = jurisdiction;
	}
	return await fetchResult<R2BucketInfo>(
		complianceConfig,
		`/accounts/${accountId}/r2/buckets/${bucketName}`,
		{
			method: "GET",
			headers,
		}
	);
}

/**
 * Create an R2 bucket with the given `bucketName` within the account given by `accountId`.
 *
 * A 400 is returned if the account already owns a bucket with this name.
 * A bucket must be explicitly deleted to be replaced.
 */
async function createR2Bucket(
	complianceConfig: ComplianceConfig,
	accountId: string,
	bucketName: string,
	location?: string,
	jurisdiction?: string,
	storageClass?: string
): Promise<void> {
	const headers: Record<string, string> = {};
	if (jurisdiction !== undefined) {
		headers["cf-r2-jurisdiction"] = jurisdiction;
	}
	return await fetchResult<void>(
		complianceConfig,
		`/accounts/${accountId}/r2/buckets`,
		{
			method: "POST",
			body: JSON.stringify({
				name: bucketName,
				...(storageClass !== undefined && { storageClass }),
				...(location !== undefined && { locationHint: location }),
			}),
			headers,
		}
	);
}

/**
 * Get an AI Search namespace for the given account.
 * Returns `null` if the namespace does not exist (404); other errors propagate.
 */
async function getAISearchNamespace(
	complianceConfig: ComplianceConfig,
	accountId: string,
	namespaceName: string
): Promise<AISearchNamespace | null> {
	try {
		return await fetchResult<AISearchNamespace>(
			complianceConfig,
			`/accounts/${accountId}/ai-search/namespaces/${namespaceName}`,
			{ method: "GET" }
		);
	} catch (e) {
		if (e instanceof APIError && e.status === 404) {
			return null;
		}
		throw e;
	}
}

/**
 * Create an AI Search namespace for the given account.
 * Used by the provisioning system when a namespace doesn't exist at deploy time.
 */
async function createAISearchNamespace(
	complianceConfig: ComplianceConfig,
	accountId: string,
	namespaceName: string
): Promise<void> {
	await fetchResult<void>(
		complianceConfig,
		`/accounts/${accountId}/ai-search/namespaces`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: namespaceName }),
		}
	);
}

/**
 * Get an Agent Memory namespace for the given account.
 * Returns `null` if the namespace does not exist (404); other errors propagate.
 *
 * Used by the provisioning system at deploy time to decide whether a
 * configured namespace needs to be created. The caller (not this function)
 * is responsible for provisioning when `null` is returned.
 */
async function getAgentMemoryNamespace(
	complianceConfig: ComplianceConfig,
	accountId: string,
	namespaceName: string
): Promise<AgentMemoryNamespace | null> {
	try {
		return await fetchResult<AgentMemoryNamespace>(
			complianceConfig,
			`/accounts/${accountId}/agent-memory/namespaces/${namespaceName}`
		);
	} catch (e) {
		if (e instanceof APIError && e.status === 404) {
			return null;
		}
		throw e;
	}
}

/**
 * Create an Agent Memory namespace for the given account.
 * Used by the provisioning system when a namespace doesn't exist at deploy time.
 */
async function createAgentMemoryNamespace(
	complianceConfig: ComplianceConfig,
	accountId: string,
	namespaceName: string
): Promise<void> {
	await fetchResult<AgentMemoryNamespace>(
		complianceConfig,
		`/accounts/${accountId}/agent-memory/namespaces`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: namespaceName }),
		}
	);
}
