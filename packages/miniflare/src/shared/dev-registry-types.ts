export type WorkerRegistry = Record<
	string,
	WorkerDefinition & {
		// stat.birthtime
		created: number;
		instanceId?: string;
	}
>;

export type WorkerDefinition = {
	/**
	 * Address of the workerd debug port for this worker's process (e.g. "127.0.0.1:12345").
	 * The debug port provides native Cap'n Proto RPC access to all services/entrypoints.
	 */
	debugPortAddress: string;
	/**
	 * The workerd service name for the default entrypoint. This varies by worker type:
	 * - Workers with assets: routes through the assets RPC proxy
	 * - Vite workers: routes through the vite proxy worker
	 * - Plain workers: routes directly to the user worker service
	 */
	defaultEntrypointService: string;
	/**
	 * The workerd service name for the user worker directly
	 * For plain workers this is identical to defaultEntrypointService, but for other
	 * workers it bypasses the Assets proxy (whether built-in or userland)
	 */
	userWorkerService: string;
	/**
	 * Queue names consumed by this Worker. Producers in other dev sessions use
	 * this to route messages for these queues to this process's queue broker.
	 */
	queueConsumers?: string[];
	/** Canonical persistence root when this instance can own shared storage. */
	storageScope?: string;
	/**
	 * Local Artifacts namespaces hosted by this instance, scoped by the
	 * canonical Artifacts persistence root so peers forward to the single
	 * running owner instead of opening the same storage twice.
	 */
	artifactsNamespaces?: {
		root: string;
		namespaces: Record<string, string>;
	};
};
