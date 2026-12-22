/**
 * Internal HTTP headers exchanged between the local Artifacts Durable Object
 * worker (`binding.worker.ts`) and the host Git sidecar (`git-sidecar.ts`).
 *
 * Node's `IncomingMessage.headers` normalizes header names to lowercase, so
 * lowercase names work directly on both Node and Fetch `Headers` APIs.
 */
export const ArtifactsHeaders = {
	BACKEND_SECRET: "x-local-artifacts-backend",
	GENERATION: "x-local-artifacts-generation",
	REQUEST_ID: "x-local-artifacts-request-id",
	STORAGE_ERROR: "x-local-artifacts-storage-error",
	OBJECT_ERROR: "x-local-artifacts-object-error",
	UPLOAD_PACK_EVENT: "x-local-artifacts-upload-pack-event",
} as const;
