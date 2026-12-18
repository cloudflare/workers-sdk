import { initApiDeployHelpersContext } from "./deploy-helpers-context";

initApiDeployHelpersContext();

export { unstable_dev } from "./dev";
export type { Unstable_DevWorker, Unstable_DevOptions } from "./dev";
export { unstable_pages } from "./pages";
export { generateTypes as experimental_generateTypes } from "./generate-types";
export type {
	Experimental_GenerateTypesOptions,
	Experimental_GenerateTypesResult,
} from "./generate-types";
export {
	uploadMTlsCertificate,
	uploadMTlsCertificateFromFs,
	listMTlsCertificates,
	getMTlsCertificate,
	getMTlsCertificateByName,
	deleteMTlsCertificate,
	uploadCaCertificateFromFs,
} from "./mtls-certificate";

// Exports from ./startDevWorker
export { convertConfigBindingsToStartWorkerBindings } from "./startDevWorker/binding-utils";
export { DevEnv } from "./startDevWorker/DevEnv";
export { startWorker } from "./startDevWorker";
export type {
	Worker,
	StartDevWorkerInput,
	StartDevWorkerOptions,
	HookValues,
	Hook,
	AsyncHook,
	Bundle,
	LogLevel,
	File,
	BinaryFile,
	Trigger,
	Binding,
	ServiceFetch,
} from "./startDevWorker/types";
export { castErrorCause, serialiseError } from "./startDevWorker/events";
export type {
	ErrorEvent,
	ConfigUpdateEvent,
	BundleStartEvent,
	BundleCompleteEvent,
	ReloadStartEvent,
	ReloadCompleteEvent,
	DevRegistryUpdateEvent,
	RuntimeErrorEvent,
	PreviewTokenExpiredEvent,
	ReadyEvent,
	ProxyWorkerIncomingRequestBody,
	ProxyWorkerOutgoingRequestBody,
	InspectorProxyWorkerIncomingWebSocketMessage,
	InspectorProxyWorkerOutgoingWebsocketMessage,
	InspectorProxyWorkerOutgoingRequestBody,
	SerializedError,
	UrlOriginParts,
	UrlOriginAndPathnameParts,
	ProxyData,
} from "./startDevWorker/events";
export type { DevToolsEvent } from "./startDevWorker/devtools";

// Exports from ./server
export { createTestHarness } from "./test-harness";
export type {
	TestHarnessOptions,
	WorkerHandle,
	TestHarness,
} from "./test-harness";

// Exports from ./integrations
export {
	unstable_getVarsForDev,
	unstable_readConfig,
	unstable_getDurableObjectClassNameToUseSQLiteMap,
	// eslint-disable-next-line @typescript-eslint/no-deprecated -- re-exporting deprecated public API for backward compatibility
	unstable_getDevCompatibilityDate,
	getPlatformProxy,
	unstable_getMiniflareWorkerOptions,
} from "./integrations";
export type {
	Unstable_Config,
	Unstable_RawConfig,
	Unstable_RawEnvironment,
	GetPlatformProxyOptions,
	PlatformProxy,
	PlatformProxyCfProperties,
	SourcelessWorkerOptions,
	Unstable_MiniflareWorkerOptions,
} from "./integrations";

// Exports from ./remoteBindings
export {
	startRemoteProxySession,
	pickRemoteBindings,
	maybeStartOrUpdateRemoteProxySession,
} from "./remoteBindings";
export type {
	StartRemoteProxySessionOptions,
	RemoteProxySession,
} from "./remoteBindings";
