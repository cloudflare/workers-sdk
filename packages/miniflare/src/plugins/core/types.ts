/**
 * Maps resource IDs to binding information for the local explorer.
 * This is passed to the explorer worker as a JSON binding.
 */
export type BindingIdMap = {
	d1: Record<string, string>; // databaseId -> bindingName
	kv: Record<string, string>; // namespaceId -> bindingName
	do: Record<string, DONamespaceInfo & { binding: string }>; // uniqueKey -> namespace info
	r2: Record<string, string>; // bucketName -> bindingName
	workflows: Record<string, WorkflowBindingInfo>; // workflowName -> binding info
	flagship: Record<string, FlagshipBindingInfo>; // appId -> binding info
	artifacts: ArtifactsExplorerInfo;
};

export type ArtifactsExplorerInfo = {
	/** Canonical Artifacts persistence root, used to match peer owners. */
	root?: string;
	/** Whether the explorer may forward requests to peers sharing `root`. */
	allowPeerForwarding?: boolean;
	namespaces: Record<string, ArtifactsNamespaceInfo>; // namespace -> info
	/**
	 * Namespaces held on disk by another live process whose dev-registry
	 * endpoint was not reachable at startup.
	 */
	externallyOwned?: string[];
	/** Set when local namespaces without a binding could not start. */
	unavailableReason?: string;
};

export type ArtifactsNamespaceInfo = {
	namespace: string;
	binding: string; // explorer service binding name in env
	bindings: string[]; // user-facing binding names using this namespace
};

export type FlagshipBindingInfo = {
	appId: string; // Flagship app id
	bindings: string[]; // user-facing binding names using this app
};

type DONamespaceInfo = {
	className: string;
	scriptName: string;
	useSQLite: boolean;
};

export type WorkflowBindingInfo = {
	name: string; // workflow name
	className: string; // entrypoint class name
	scriptName: string; // script containing the workflow
	binding: string; // proxy binding name in env
	engineBinding: string; // Engine DO namespace binding for direct access
};

/**
 * Per-worker resource bindings for the local explorer.
 * Maps worker names to their resource bindings with IDs.
 */
export type WorkerResourceBindings = {
	kv: { id: string; bindingName: string }[];
	d1: { id: string; bindingName: string }[];
	r2: {
		/** id = bucket name */
		id: string;
		bindingName: string;
	}[];
	do: {
		/** id = `${scriptName}-${className}` */
		id: string;
		bindingName: string;
		className: string;
		scriptName: string;
		useSqlite: boolean;
	}[];
	workflows: {
		/** id = workflow name */
		id: string;
		bindingName: string;
		className: string;
		scriptName: string;
	}[];
	sendEmail: {
		bindingName: string;
	}[];
	flagship: {
		/** id = Flagship app id */
		id: string;
		bindingName: string;
	}[];
};

export type WorkerTriggerMetadata = {
	crons: string[];
};

export type WorkerExplorerMetadata = {
	bindings: WorkerResourceBindings;
	triggers: WorkerTriggerMetadata;
	/**
	 * Opaque, stable identifier for the Worker's project root. This allows the
	 * Local Explorer UI to scope browser persistence without exposing a local
	 * filesystem path.
	 */
	persistenceScope?: string;
};

export type ExplorerWorkerOpts = Record<string, WorkerExplorerMetadata>;
