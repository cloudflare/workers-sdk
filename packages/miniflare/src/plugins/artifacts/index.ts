import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createConnection } from "node:net";
import path from "node:path";
import SCRIPT from "worker:artifacts/binding";
import SCRIPT_WRAPPED_BINDING from "worker:artifacts/wrapped-binding";
import { ArtifactsHeaders } from "../../workers/artifacts/headers";
import {
	buildRemoteProxyProps,
	getEnvBindingsOfType,
	getPersistPath,
	getRemoteProxyConnectionString,
	ProxyNodeBinding,
	remoteProxyClientWorker,
} from "../shared";
import { getArtifactsNamespaceEventBindings } from "./events";
import { assertGitAvailable } from "./git-client";
import {
	assertSupportedGitLayout,
	canonicaliseArtifactsRoot,
	findLocalNamespaces,
	hasLiveExternalNamespaceOwner,
	NamespaceOwnedByOtherProcessError,
	recordLocalNamespace,
} from "./storage";
import type { ParsedInstanceOptions } from "../../config/schema";
import type { Service, Socket } from "../../runtime";
import type { WorkerRegistry } from "../../shared/dev-registry-types";
import type {
	MiniflareBinding,
	ParsedDevConfig,
	ParsedWorkerOptions,
	Plugin,
} from "../shared";
import type { ArtifactsController } from "./controller";
import type { ArtifactsEventSubscriptionRoute } from "./events";

export {
	ArtifactsController,
	type LocalArtifactsBackend,
	type LocalArtifactsBackendOptions,
} from "./controller";
export type { GitSidecar } from "./git-sidecar";
// Referenced by the public `PluginServicesOptions`, so the type bundle needs it.
export type { ArtifactsEventSubscriptionRoute } from "./events";

export const ARTIFACTS_PLUGIN_NAME = "artifacts";
const ARTIFACTS_REMOTE_SERVICE_NAME = `${ARTIFACTS_PLUGIN_NAME}:remote`;
const ENTRYPOINT = "LocalArtifactsNamespace";
const EXPLORER_ENTRYPOINT = "LocalArtifactsExplorer";
/** `cf --local` can create repositories here before any binding names it. */
const DEFAULT_NAMESPACE = "default";
const OBJECT_CLASS = "LocalArtifactsNamespaceObject";
const WRAPPED_BINDING_MODULE = `${ARTIFACTS_PLUGIN_NAME}:local-binding`;
const LOCAL_NAMESPACE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

// Artifacts routes like every other binding: remote only when `dev.remote` is
// `true` and the Worker has a remote proxy connection.

/** Returns the namespaces served by the local simulator for these bindings. */
export function getLocalArtifactsNamespaceNames(
	bindings: [
		name: string,
		binding: Extract<MiniflareBinding, { type: "artifacts" }>,
	][],
	dev: ParsedDevConfig | undefined
): Set<string> {
	return new Set(
		bindings
			.filter(([, binding]) => !getRemoteProxyConnectionString(binding, dev))
			.map(([, binding]) => binding.namespace)
	);
}

function validateLocalNamespace(namespace: string): void {
	if (!LOCAL_NAMESPACE_PATTERN.test(namespace)) {
		throw new Error(`Invalid local Artifacts namespace: ${namespace}`);
	}
}

function namespaceId(namespace: string): string {
	// 128 bits keeps storage paths short enough for workerd's SQLite files on Windows.
	return createHash("sha256").update(namespace).digest("hex").slice(0, 32);
}

function localServiceName(namespace: string): string {
	return `${ARTIFACTS_PLUGIN_NAME}-${namespaceId(namespace)}`;
}

/** Local namespaces the Local Explorer API can manage. */
export interface LocalArtifactsExplorerNamespaces {
	/** Canonical Artifacts persistence root, used to match peer owners. */
	root: string;
	/** Local namespaces hosted by this instance (bound + locally-started unbound). */
	namespaces: string[];
	/** Unbound namespaces hosted locally by this instance. */
	unbound: string[];
	/** Whether the explorer may forward requests to peers sharing `root`. */
	allowPeerForwarding: boolean;
	/**
	 * Namespaces held on disk by another live process whose dev-registry
	 * endpoint is not currently reachable (for example, a restarted dev server
	 * blocked by a crashed predecessor's stale registry entry).
	 */
	externallyOwned?: string[];
	/** Why unbound namespaces could not start, such as missing Git. */
	unavailableReason?: string;
}

const PEER_PROBE_TIMEOUT_MS = 250;

function parseHostPort(address: string): { host: string; port: number } | null {
	const trimmed = address.trim();
	const bracketMatch = /^\[([^\]]+)\]:(\d+)$/.exec(trimmed);
	const host = bracketMatch
		? bracketMatch[1]
		: trimmed.slice(0, trimmed.lastIndexOf(":"));
	const portText = bracketMatch
		? bracketMatch[2]
		: trimmed.slice(trimmed.lastIndexOf(":") + 1);
	const port = Number(portText);
	if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) {
		return null;
	}
	return { host, port };
}

function isDebugPortReachable(address: string): Promise<boolean> {
	const parsed = parseHostPort(address);
	if (!parsed) {
		return Promise.resolve(false);
	}
	return new Promise<boolean>((resolve) => {
		let settled = false;
		const finish = (reachable: boolean) => {
			if (settled) {
				return;
			}
			settled = true;
			socket.destroy();
			resolve(reachable);
		};
		const socket = createConnection({
			host: parsed.host,
			port: parsed.port,
		});
		socket.setTimeout(PEER_PROBE_TIMEOUT_MS);
		socket.once("connect", () => finish(true));
		socket.once("timeout", () => finish(false));
		socket.once("error", () => finish(false));
	});
}

/**
 * Returns local Artifacts namespaces already hosted by a reachable peer
 * instance sharing the exact same canonical persistence root.
 */
async function findPeerOwnedArtifactsNamespaces(
	registry: WorkerRegistry | undefined,
	selfInstanceId: string | undefined,
	canonicalRoot: string
): Promise<Set<string>> {
	const owned = new Set<string>();
	if (!registry) {
		return owned;
	}
	const matchingDefinitions = Object.values(registry).filter(
		(definition) =>
			definition.instanceId !== selfInstanceId &&
			definition.artifactsNamespaces?.root === canonicalRoot &&
			typeof definition.debugPortAddress === "string"
	);
	const addresses = [
		...new Set(
			matchingDefinitions.map((definition) => definition.debugPortAddress)
		),
	];
	const reachability = new Map(
		await Promise.all(
			addresses.map(
				async (address) =>
					[address, await isDebugPortReachable(address)] as const
			)
		)
	);
	for (const definition of matchingDefinitions) {
		if (!reachability.get(definition.debugPortAddress)) {
			continue;
		}
		for (const namespace of Object.keys(
			definition.artifactsNamespaces?.namespaces ?? {}
		)) {
			owned.add(namespace);
		}
	}
	return owned;
}

/**
 * Computes which local Artifacts namespaces this instance hosts for the Local
 * Explorer:
 * - Ordinary dev sessions only host namespaces bound by their Workers.
 * - Shared-storage explorer instances (such as `cf --local`) also discover
 *   persisted namespaces under `<persist>/artifacts/` plus `default`, skipping
 *   any namespace already hosted by a reachable peer in the dev registry so the
 *   explorer forwards to that single storage owner instead of opening storage
 *   twice.
 * Missing Git only disables locally-started unbound namespaces.
 */
export async function getLocalArtifactsExplorerNamespaces(
	allWorkerOpts: ParsedWorkerOptions[],
	sharedOptions: Pick<
		ParsedInstanceOptions,
		| "resourcePersistencePath"
		| "unsafeEnableSharedStorage"
		| "unsafeLocalExplorer"
	>,
	tmpPath: string,
	peerRegistry?: WorkerRegistry,
	selfInstanceId?: string,
	selfOwnerId?: string
): Promise<LocalArtifactsExplorerNamespaces> {
	const bound = new Set<string>();
	for (const { config, dev } of allWorkerOpts) {
		for (const namespace of getLocalArtifactsNamespaceNames(
			getEnvBindingsOfType(config, "artifacts"),
			dev
		)) {
			bound.add(namespace);
		}
	}
	const root = getPersistPath(
		ARTIFACTS_PLUGIN_NAME,
		tmpPath,
		sharedOptions.resourcePersistencePath
	);
	const enableUnbound = Boolean(
		sharedOptions.unsafeLocalExplorer && sharedOptions.unsafeEnableSharedStorage
	);
	if (!enableUnbound) {
		if (bound.size === 0) {
			return {
				root,
				namespaces: [],
				unbound: [],
				allowPeerForwarding: false,
			};
		}
		return {
			root: await canonicaliseArtifactsRoot(root),
			namespaces: [...bound].sort(),
			unbound: [],
			allowPeerForwarding: false,
		};
	}
	const canonicalRoot = await canonicaliseArtifactsRoot(root);
	const peerOwned = await findPeerOwnedArtifactsNamespaces(
		peerRegistry,
		selfInstanceId,
		canonicalRoot
	);
	const candidates = await findLocalNamespaces(root, namespaceId);
	candidates.push(DEFAULT_NAMESPACE);
	const unbound: string[] = [];
	const externallyOwned: string[] = [];
	for (const namespace of new Set(candidates)) {
		if (
			bound.has(namespace) ||
			peerOwned.has(namespace) ||
			!LOCAL_NAMESPACE_PATTERN.test(namespace)
		) {
			continue;
		}
		if (
			selfOwnerId !== undefined &&
			(await hasLiveExternalNamespaceOwner(
				path.join(root, namespaceId(namespace)),
				selfOwnerId
			))
		) {
			externallyOwned.push(namespace);
			continue;
		}
		unbound.push(namespace);
	}
	if (unbound.length > 0) {
		try {
			await assertGitAvailable();
		} catch (error) {
			return {
				root: canonicalRoot,
				namespaces: [...bound].sort(),
				unbound: [],
				allowPeerForwarding: true,
				...(externallyOwned.length > 0
					? { externallyOwned: externallyOwned.sort() }
					: {}),
				unavailableReason:
					error instanceof Error ? error.message : String(error),
			};
		}
	}
	return {
		root: canonicalRoot,
		namespaces: [...bound, ...unbound].sort(),
		unbound: unbound.sort(),
		allowPeerForwarding: true,
		...(externallyOwned.length > 0
			? { externallyOwned: externallyOwned.sort() }
			: {}),
	};
}

/**
 * Returns the map of locally hosted namespace names to workerd service names
 * for dev-registry advertisement, or `undefined` when this instance hosts none.
 */
export function getHostedArtifactsNamespacesRecord(
	info: Pick<LocalArtifactsExplorerNamespaces, "root" | "namespaces">
): { root: string; namespaces: Record<string, string> } | undefined {
	if (info.namespaces.length === 0) {
		return undefined;
	}
	return {
		root: info.root,
		namespaces: Object.fromEntries(
			info.namespaces.map((namespace) => [
				namespace,
				localServiceName(namespace),
			])
		),
	};
}

/**
 * Starts instance-wide unbound Artifacts namespaces for shared-storage
 * explorer instances (called once alongside global services).
 */
export async function getUnboundArtifactsExplorerServices({
	sharedOptions,
	tmpPath,
	unbound,
	artifactsController,
	eventSubscriptions,
}: {
	sharedOptions: Pick<ParsedInstanceOptions, "resourcePersistencePath">;
	tmpPath: string;
	unbound: string[];
	artifactsController: ArtifactsController;
	eventSubscriptions: ArtifactsEventSubscriptionRoute[];
}): Promise<{
	services: Service[];
	sockets: Socket[];
	externallyOwned: string[];
}> {
	if (unbound.length === 0) {
		return { services: [], sockets: [], externallyOwned: [] };
	}
	const root = getPersistPath(
		ARTIFACTS_PLUGIN_NAME,
		tmpPath,
		sharedOptions.resourcePersistencePath
	);
	const services: Service[] = [];
	const sockets: Socket[] = [];
	const externallyOwned: string[] = [];
	for (const namespace of unbound) {
		try {
			const local = await createLocalNamespaceRuntime(
				root,
				namespace,
				artifactsController,
				eventSubscriptions,
				{ bound: false }
			);
			sockets.push(local.socket);
			services.push(...local.services);
		} catch (error) {
			if (error instanceof NamespaceOwnedByOtherProcessError) {
				externallyOwned.push(namespace);
				continue;
			}
			throw error;
		}
	}
	return { services, sockets, externallyOwned };
}

/** The binding name of a namespace's Local Explorer service. */
export function getArtifactsExplorerBindingName(namespace: string): string {
	return `MINIFLARE_ARTIFACTS_${namespaceId(namespace)}`;
}

/** The Local Explorer's administrative entrypoint for one local namespace. */
export function getArtifactsExplorerService(namespace: string) {
	return { name: localServiceName(namespace), entrypoint: EXPLORER_ENTRYPOINT };
}

export const ARTIFACTS_PLUGIN: Plugin = {
	bindingTypeDescription: "Artifacts",
	getBindings(options) {
		return getEnvBindingsOfType(options.config, "artifacts").map(
			([name, binding]) => {
				const remoteConnection = getRemoteProxyConnectionString(
					binding,
					options.dev
				);
				if (remoteConnection === undefined) {
					validateLocalNamespace(binding.namespace);
					return {
						name,
						wrapped: {
							moduleName: WRAPPED_BINDING_MODULE,
							innerBindings: [
								{
									name: "namespace",
									service: {
										name: localServiceName(binding.namespace),
										entrypoint: ENTRYPOINT,
									},
								},
							],
						},
					};
				}
				return {
					name,
					service: {
						name: ARTIFACTS_REMOTE_SERVICE_NAME,
						props: buildRemoteProxyProps(remoteConnection, name),
					},
				};
			}
		);
	},
	getNodeBindings(options) {
		return Object.fromEntries(
			getEnvBindingsOfType(options.config, "artifacts").map(([name]) => [
				name,
				new ProxyNodeBinding(),
			])
		);
	},
	async getServices({
		options,
		sharedOptions,
		tmpPath,
		artifactsController,
		artifactsEventSubscriptions,
	}) {
		const bindings = getEnvBindingsOfType(options.config, "artifacts");
		const services: Service[] = [];
		const sockets: Socket[] = [];
		if (
			bindings.some(([, binding]) =>
				getRemoteProxyConnectionString(binding, options.dev)
			)
		) {
			services.push({
				name: ARTIFACTS_REMOTE_SERVICE_NAME,
				worker: remoteProxyClientWorker(),
			});
		}
		const namespaces = getLocalArtifactsNamespaceNames(bindings, options.dev);
		if (namespaces.size > 0) {
			await assertGitAvailable();
		}
		const root = getPersistPath(
			ARTIFACTS_PLUGIN_NAME,
			tmpPath,
			sharedOptions.resourcePersistencePath
		);

		for (const namespace of namespaces) {
			const local = await createLocalNamespaceRuntime(
				root,
				namespace,
				artifactsController,
				artifactsEventSubscriptions,
				{ bound: true }
			);
			sockets.push(local.socket);
			services.push(...local.services);
		}
		return { services, extensions: [], sockets };
	},
	getExtensions({ options }) {
		const hasLocalBinding = options.some((worker) =>
			getEnvBindingsOfType(worker.config, "artifacts").some(
				([, binding]) => !getRemoteProxyConnectionString(binding, worker.dev)
			)
		);
		if (!hasLocalBinding) {
			return [];
		}
		return [
			{
				modules: [
					{
						name: WRAPPED_BINDING_MODULE,
						esModule: SCRIPT_WRAPPED_BINDING(),
						internal: true,
					},
				],
			},
		];
	},
};

async function createLocalNamespaceRuntime(
	root: string,
	namespace: string,
	artifactsController: ArtifactsController,
	eventSubscriptions: ArtifactsEventSubscriptionRoute[],
	{ bound }: { bound: boolean }
): Promise<{ services: Service[]; socket: Socket }> {
	await mkdir(root, { recursive: true });
	await assertSupportedGitLayout(root);
	const persistPath = path.join(root, namespaceId(namespace));
	const metadataPath = path.join(persistPath, "metadata").replaceAll("\\", "/");
	await mkdir(metadataPath, { recursive: true });
	await assertSupportedGitLayout(metadataPath);
	const serviceName = localServiceName(namespace);
	const socketName = `${serviceName}-git`;
	const { createdAt } = await recordLocalNamespace(persistPath, namespace);
	// Only bound namespaces print their remote prefix: an explorer-only
	// instance, such as one `cf --local` command, may stop straight away.
	const { sidecar, advertisedPort } = await artifactsController.get(
		path.join(persistPath, "git"),
		{
			...(bound ? { namespace } : {}),
			portFile: path.join(persistPath, "git-port"),
			socketName,
			keepRecordedPort: !bound,
			ownerPersistPath: persistPath,
			// Bound sessions wait briefly so a concurrent short-lived `cf --local`
			// command can finish without failing dev startup.
			waitForOwnerMs: bound ? 2_000 : 0,
		}
	);
	const storageName = `${serviceName}-storage`;
	const backendName = `${serviceName}-backend`;
	// Git clients connect to `port`, which the controller holds and forwards to
	// this socket, so workerd can pick its own port.
	const socket: Socket = {
		name: socketName,
		address: "127.0.0.1:0",
		http: {},
		service: { name: serviceName, entrypoint: ENTRYPOINT },
	};
	const storageService: Service = {
		name: storageName,
		disk: { path: metadataPath, writable: true },
	};
	const gitBackendService: Service = {
		name: backendName,
		external: {
			address: sidecar.address,
			http: {
				injectRequestHeaders: [
					{ name: ArtifactsHeaders.BACKEND_SECRET, value: sidecar.secret },
				],
			},
		},
	};
	const bindingService: Service = {
		name: serviceName,
		worker: {
			compatibilityDate: "2026-09-03",
			modules: [{ name: "binding.worker.js", esModule: SCRIPT() }],
			bindings: [
				{
					name: "config",
					json: JSON.stringify({
						namespace,
						origin: `http://127.0.0.1:${advertisedPort}`,
						createdAt,
					}),
				},
				{
					name: "localArtifactsNamespace",
					durableObjectNamespace: { className: OBJECT_CLASS },
				},
				{ name: "gitBackend", service: { name: backendName } },
				...getArtifactsNamespaceEventBindings(eventSubscriptions, namespace),
			],
			// Keys must be unique across namespaces in one workerd, but should
			// not repeat the long service prefix in SQLite's directory name.
			durableObjectNamespaces: [
				{ className: OBJECT_CLASS, uniqueKey: namespaceId(namespace) },
			],
			durableObjectStorage: { localDisk: storageName },
		},
	};
	return {
		services: [storageService, gitBackendService, bindingService],
		socket,
	};
}
