// Local Explorer Worker
// Serves the explorer UI and provides a REST API for viewing and manipulating user resources

import { Hono } from "hono/tiny";
import mime from "mime";
import { z } from "miniflare:zod";
import { CorePaths } from "../core";
import { fetchFromPeer, getPeerUrlsIfAggregating } from "./aggregation";
import { errorResponse, validateQuery, validateRequestBody } from "./common";
import { wrapResponse } from "./common";
import { EXPLORER_REFRESH_HEADER } from "./explorer-refresh";
import {
	zArtifactsRepoTokensListData,
	zArtifactsReposCreateData,
	zArtifactsReposForkData,
	zArtifactsReposImportData,
	zArtifactsReposListData,
	zArtifactsTokensCreateData,
	zD1ListDatabasesData,
	zD1RawDatabaseQueryData,
	zDurableObjectsNamespaceListObjectsData,
	zDurableObjectsNamespaceQuerySqliteData,
	zEmailListRoutingData,
	zEmailListSendingData,
	zEmailSendRoutingData,
	zR2BucketDeleteObjectsData,
	zR2BucketListObjectsData,
	zLocalExplorerDispatchScheduledData,
	zWorkersKvNamespaceDeleteMultipleKeyValuePairsData,
	zWorkersKvNamespaceGetMultipleKeyValuePairsData,
	zWorkersKvNamespaceListANamespaceSKeysData,
	zWorkersKvNamespaceListNamespacesData,
	zFlagshipCreateFlagData,
	zFlagshipEvaluateFlagPostData,
	zFlagshipListFlagsData,
	zFlagshipPatchFlagData,
	zFlagshipUpdateFlagData,
	zWorkersKvNamespaceWriteMultipleKeyValuePairsData,
	zObservabilityQueryData,
	zWorkflowsBatchDeleteInstancesData,
	zWorChangeStatusWorkflowInstanceData,
	zWorkflowsListInstancesData,
} from "./generated/zod.gen";
import openApiSpec from "./openapi.local.json";
import {
	createArtifactsRepo,
	createArtifactsToken,
	deleteArtifactsRepo,
	describeImportBodyIssue,
	describeRepoBodyIssue,
	describeTokenBodyIssue,
	forkArtifactsRepo,
	getArtifactsNamespace,
	getArtifactsRepo,
	importArtifactsRepo,
	listArtifactsNamespaces,
	listArtifactsRepos,
	listArtifactsRepoTokens,
	revokeArtifactsToken,
	validateArtifactsBody,
	validateArtifactsQuery,
} from "./resources/artifacts";
import { listD1Databases, rawD1Database } from "./resources/d1";
import { listDONamespaces, listDOObjects, queryDOSqlite } from "./resources/do";
import {
	getReceivedEmail,
	getReceivedEmailByCaptureId,
	getResendDraft,
	getSentEmail,
	listReceivedEmails,
	listSentEmails,
	resendCapturedEmail,
	sendTestEmail,
} from "./resources/email";
import {
	createFlagshipFlag,
	deleteFlagshipFlag,
	evaluateFlagshipApp,
	evaluateFlagshipAppQuery,
	getFlagshipFlag,
	listFlagshipApps,
	listFlagshipFlags,
	patchFlagshipFlag,
	updateFlagshipFlag,
} from "./resources/flagship";
import {
	bulkDeleteKVValues,
	bulkGetKVValues,
	bulkWriteKVValues,
	deleteKVValue,
	getKVKeyMetadata,
	getKVValue,
	listKVKeys,
	listKVNamespaces,
	putKVValue,
} from "./resources/kv";
import { clearTraces, runQuery } from "./resources/observability";
import {
	deleteR2Object,
	deleteR2Objects,
	getR2Object,
	listR2Buckets,
	listR2Objects,
	putR2Object,
} from "./resources/r2";
import { dispatchScheduledToWorker } from "./resources/scheduled";
import {
	changeWorkflowInstanceStatus,
	createWorkflowInstance,
	deleteWorkflow,
	deleteWorkflowInstance,
	deleteWorkflowInstances,
	getWorkflowDetails,
	getWorkflowInstanceDetails,
	listWorkflowInstances,
	listWorkflows,
	sendWorkflowInstanceEvent,
} from "./resources/workflows";
import { telemetryMiddleware } from "./telemetry";
import type {
	BindingIdMap,
	ExplorerWorkerOpts,
} from "../../plugins/core/types";
import type { WorkerRegistry } from "../../shared/dev-registry-types";
import type { CoreBindings } from "../core";
import type { WorkerdDebugPortConnector } from "../core/dev-registry-proxy-shared.worker";
import type { EmailStoreService } from "../email/storage";
import type { FlagshipAdmin } from "../flagship/admin";
import type { ADMIN_API } from "../flagship/constants";
import type { LocalExplorerWorker } from "./generated";

// Generated object schemas strip unknown keys, so reject invalid rollback
// combinations before parsing rather than silently dropping the option.
const zWorkflowInstanceStatusBody = z.preprocess((value, ctx) => {
	if (
		typeof value === "object" &&
		value !== null &&
		Object.hasOwn(value, "rollback") &&
		(value as { status?: unknown }).status !== "terminate"
	) {
		ctx.addIssue({
			code: "custom",
			message: "'rollback' is only valid when terminating.",
		});
	}
	return value;
}, zWorChangeStatusWorkflowInstanceData.shape.body);

export type Env = {
	[key: string]: unknown;
	[CoreBindings.JSON_LOCAL_EXPLORER_BINDING_MAP]: BindingIdMap;
	[CoreBindings.EXPLORER_DISK]: Fetcher;
	// Loopback service for calling Node.js endpoints:
	// - /core/dev-registry for cross-instance aggregation
	// - /core/do-storage for DO storage listing
	[CoreBindings.SERVICE_LOOPBACK]: Fetcher;
	// Worker names for this instance, used to filter self from dev registry during aggregation
	[CoreBindings.JSON_LOCAL_EXPLORER_WORKER_NAMES]: string[];
	[CoreBindings.SERVICE_D1]: Fetcher;
	[CoreBindings.SERVICE_FLAGSHIP]: Record<
		typeof ADMIN_API,
		(appId: string) => FlagshipAdmin
	>;
	[CoreBindings.SERVICE_KV]: Fetcher;
	[CoreBindings.SERVICE_R2]: Fetcher;
	// Per-worker resource bindings for the /local/workers endpoint
	[CoreBindings.JSON_EXPLORER_WORKER_OPTS]: ExplorerWorkerOpts;
	[CoreBindings.JSON_TELEMETRY_CONFIG]: { enabled: boolean; deviceId?: string };
	[CoreBindings.DEV_REGISTRY_DEBUG_PORT]: WorkerdDebugPortConnector;
	// Internal observability collector's read API — only bound when local
	// observability is enabled (see getExplorerServices).
	[CoreBindings.SERVICE_OBSERVABILITY_COLLECTOR]?: Fetcher;
	// Email store RPC. Backs the Email tab's routing/sending views.
	[CoreBindings.SERVICE_EMAIL_STORE]: EmailStoreService;
};

export type AppBindings = { Bindings: Env };

const EXPLORER_API_PATH = `${CorePaths.EXPLORER}/api`;

const app = new Hono<AppBindings>().basePath(CorePaths.EXPLORER);

// Global error handler - catches all uncaught errors and wraps them in an error response
app.onError((err) => {
	return errorResponse(500, 10000, err.message);
});

// ============================================================================
// Middleware
// ============================================================================

// Host/Origin checks are done in entry.worker.ts BEFORE
// header rewriting to ensure we check the actual browser-sent headers.
// This middleware only handles CORS headers for valid requests.
app.use("/api/*", async (c, next) => {
	const origin = c.req.header("Origin");

	if (c.req.method === "OPTIONS") {
		return new Response(null, {
			status: 204,
			headers: {
				"Access-Control-Allow-Origin": origin ?? "*",
				"Access-Control-Allow-Methods":
					"GET, POST, PUT, PATCH, DELETE, OPTIONS",
				"Access-Control-Allow-Headers": `Content-Type, cf-metadata-only, cf-r2-custom-metadata, If-None-Match, If-Modified-Since, ${EXPLORER_REFRESH_HEADER}`,
				"Access-Control-Max-Age": "86400",
			},
		});
	}

	await next();

	if (origin) {
		c.res.headers.set("Access-Control-Allow-Origin", origin);
		if (c.res.headers.has("ETag")) {
			c.res.headers.append("Access-Control-Expose-Headers", "ETag");
		}
	}
});

app.use("/api/*", telemetryMiddleware);

// ============================================================================
// Static Asset Serving
// ============================================================================

/**
 * Get the MIME type for a file path, with charset for text types
 */
function getContentType(filePath: string): string {
	let contentType = mime.getType(filePath);
	if (contentType?.startsWith("text/") && !contentType.includes("charset")) {
		contentType = `${contentType}; charset=utf-8`;
	}
	return contentType || "application/octet-stream";
}

app.get("/*", async (c, next) => {
	if (c.req.path.startsWith(EXPLORER_API_PATH)) {
		// continue on to API routes
		return next();
	}

	// Some simple asset path handling...
	let assetPath = c.req.path.replace(CorePaths.EXPLORER, "") || "/index.html";
	if (assetPath === "/") {
		assetPath = "/index.html";
	}

	// Try to fetch the requested asset
	const response = await c.env.MINIFLARE_EXPLORER_DISK.fetch(
		new URL(assetPath, "http://placeholder")
	);

	if (response.ok) {
		const contentType = getContentType(assetPath);
		return new Response(response.body, {
			headers: { "Content-Type": contentType },
		});
	}

	// SPA fallback - serve index.html for unmatched routes
	const indexResponse = await c.env.MINIFLARE_EXPLORER_DISK.fetch(
		new URL("index.html", "http://placeholder")
	);

	if (indexResponse.ok) {
		return new Response(indexResponse.body, {
			headers: { "Content-Type": "text/html; charset=utf-8" },
		});
	}

	return c.notFound();
});

// ============================================================================
// OpenAPI Spec Endpoint
// ============================================================================

app.get("/api", (c) => c.json(openApiSpec));

// ============================================================================
// KV Endpoints
// ============================================================================

app.get(
	"/api/storage/kv/namespaces",
	// The query params are optional, so the whole schema is wrapped in an optional,
	// but hono's validator will always receive an object.
	// This just unwraps it so we can validate the inner schema.
	// The inner schema has all the individual params as optional
	validateQuery(zWorkersKvNamespaceListNamespacesData.shape.query.unwrap()),
	(c) => listKVNamespaces(c, c.req.valid("query"))
);

app.get(
	"/api/storage/kv/namespaces/:namespace_id/keys",
	validateQuery(
		zWorkersKvNamespaceListANamespaceSKeysData.shape.query.unwrap()
	),
	(c) => listKVKeys(c, c.req.valid("query"))
);

app.get("/api/storage/kv/namespaces/:namespace_id/metadata/:key_name", (c) =>
	getKVKeyMetadata(c, c.req.param("namespace_id"), c.req.param("key_name"))
);

app.get("/api/storage/kv/namespaces/:namespace_id/values/:key_name", (c) =>
	getKVValue(c, c.req.param("namespace_id"), c.req.param("key_name"))
);

app.put("/api/storage/kv/namespaces/:namespace_id/values/:key_name", (c) =>
	putKVValue(c, c.req.param("namespace_id"), c.req.param("key_name"))
);

app.delete("/api/storage/kv/namespaces/:namespace_id/values/:key_name", (c) =>
	deleteKVValue(c, c.req.param("namespace_id"), c.req.param("key_name"))
);

app.put(
	"/api/storage/kv/namespaces/:namespace_id/bulk",
	validateRequestBody(
		zWorkersKvNamespaceWriteMultipleKeyValuePairsData.shape.body,
		{ malformedJsonAsValidationError: true }
	),
	(c) => bulkWriteKVValues(c, c.req.valid("json"))
);

app.post(
	"/api/storage/kv/namespaces/:namespace_id/bulk/delete",
	validateRequestBody(
		zWorkersKvNamespaceDeleteMultipleKeyValuePairsData.shape.body,
		{ malformedJsonAsValidationError: true }
	),
	(c) => bulkDeleteKVValues(c, c.req.valid("json"))
);

app.post(
	"/api/storage/kv/namespaces/:namespace_id/bulk/get",
	validateRequestBody(
		zWorkersKvNamespaceGetMultipleKeyValuePairsData.shape.body
	),
	(c) => bulkGetKVValues(c, c.req.valid("json"))
);

// ============================================================================
// D1 Endpoints
// ============================================================================

app.get(
	"/api/d1/database",
	validateQuery(zD1ListDatabasesData.shape.query.unwrap()),
	(c) => listD1Databases(c, c.req.valid("query"))
);

app.post(
	"/api/d1/database/:database_id/raw",
	validateRequestBody(zD1RawDatabaseQueryData.shape.body),
	(c) => rawD1Database(c, c.req.param("database_id"), c.req.valid("json"))
);

// ============================================================================
// Durable Objects Endpoints
// ============================================================================

app.get("/api/workers/durable_objects/namespaces", (c) => listDONamespaces(c));

app.get(
	"/api/workers/durable_objects/namespaces/:namespace_id/objects",
	validateQuery(zDurableObjectsNamespaceListObjectsData.shape.query.unwrap()),
	(c) => listDOObjects(c, c.req.param("namespace_id"), c.req.valid("query"))
);

app.post(
	"/api/workers/durable_objects/namespaces/:namespace_id/query",
	validateRequestBody(zDurableObjectsNamespaceQuerySqliteData.shape.body),
	(c) => queryDOSqlite(c, c.req.param("namespace_id"), c.req.valid("json"))
);

// ============================================================================
// R2 Endpoints
// ============================================================================

app.get("/api/r2/buckets", listR2Buckets);

app.get(
	"/api/r2/buckets/:bucket_name/objects",
	validateQuery(zR2BucketListObjectsData.shape.query.unwrap()),
	(c) => listR2Objects(c, c.req.param("bucket_name"), c.req.valid("query"))
);

app.get("/api/r2/buckets/:bucket_name/objects/:object_key", (c) =>
	getR2Object(c, c.req.param("bucket_name"), c.req.param("object_key"), {
		"cf-metadata-only": c.req.header("cf-metadata-only"),
		"if-none-match": c.req.header("if-none-match"),
		"if-modified-since": c.req.header("if-modified-since"),
	})
);

app.put("/api/r2/buckets/:bucket_name/objects/:object_key", (c) =>
	putR2Object(c, c.req.param("bucket_name"), c.req.param("object_key"), {
		"content-type": c.req.header("content-type"),
		"cf-r2-custom-metadata": c.req.header("cf-r2-custom-metadata"),
	})
);

app.delete("/api/r2/buckets/:bucket_name/objects/:object_key{.+}", (c) =>
	deleteR2Object(c, c.req.param("bucket_name"), c.req.param("object_key"))
);

app.delete(
	"/api/r2/buckets/:bucket_name/objects",
	validateRequestBody(zR2BucketDeleteObjectsData.shape.body),
	(c) => deleteR2Objects(c, c.req.param("bucket_name"), c.req.valid("json"))
);

// ============================================================================
// Workflows Endpoints
// ============================================================================

app.get("/api/workflows", (c) => listWorkflows(c));

app.get("/api/workflows/:workflow_name", (c) =>
	getWorkflowDetails(c, c.req.param("workflow_name"))
);

app.delete("/api/workflows/:workflow_name", (c) =>
	deleteWorkflow(c, c.req.param("workflow_name"))
);

app.get(
	"/api/workflows/:workflow_name/instances",
	validateQuery(zWorkflowsListInstancesData.shape.query.unwrap()),
	(c) =>
		listWorkflowInstances(c, c.req.param("workflow_name"), c.req.valid("query"))
);

app.post("/api/workflows/:workflow_name/instances", (c) =>
	createWorkflowInstance(c, c.req.param("workflow_name"))
);

app.post(
	"/api/workflows/:workflow_name/instances/batch/delete",
	validateRequestBody(zWorkflowsBatchDeleteInstancesData.shape.body),
	(c) =>
		deleteWorkflowInstances(
			c,
			c.req.param("workflow_name"),
			c.req.valid("json")
		)
);

app.get("/api/workflows/:workflow_name/instances/:instance_id", (c) =>
	getWorkflowInstanceDetails(
		c,
		c.req.param("workflow_name"),
		c.req.param("instance_id")
	)
);

app.patch(
	"/api/workflows/:workflow_name/instances/:instance_id/status",
	validateRequestBody(zWorkflowInstanceStatusBody),
	(c) =>
		changeWorkflowInstanceStatus(
			c,
			c.req.param("workflow_name"),
			c.req.param("instance_id"),
			c.req.valid("json")
		)
);

app.post(
	"/api/workflows/:workflow_name/instances/:instance_id/events/:event_type",
	(c) =>
		sendWorkflowInstanceEvent(
			c,
			c.req.param("workflow_name"),
			c.req.param("instance_id"),
			c.req.param("event_type")
		)
);

app.delete("/api/workflows/:workflow_name/instances/:instance_id", (c) =>
	deleteWorkflowInstance(
		c,
		c.req.param("workflow_name"),
		c.req.param("instance_id")
	)
);

// ============================================================================
// Flagship Endpoints
// ============================================================================

app.get("/api/flagship/apps", (c) => listFlagshipApps(c));

app.get(
	"/api/flagship/apps/:app_id/flags",
	validateQuery(zFlagshipListFlagsData.shape.query.unwrap()),
	(c) => listFlagshipFlags(c, c.req.param("app_id"), c.req.valid("query"))
);

app.post(
	"/api/flagship/apps/:app_id/flags",
	validateRequestBody(zFlagshipCreateFlagData.shape.body),
	(c) => createFlagshipFlag(c, c.req.param("app_id"), c.req.valid("json"))
);

app.get("/api/flagship/apps/:app_id/flags/:flag_key", (c) =>
	getFlagshipFlag(c, c.req.param("app_id"), c.req.param("flag_key"))
);

app.put(
	"/api/flagship/apps/:app_id/flags/:flag_key",
	validateRequestBody(zFlagshipUpdateFlagData.shape.body),
	(c) =>
		updateFlagshipFlag(
			c,
			c.req.param("app_id"),
			c.req.param("flag_key"),
			c.req.valid("json")
		)
);

app.patch(
	"/api/flagship/apps/:app_id/flags/:flag_key",
	validateRequestBody(zFlagshipPatchFlagData.shape.body),
	(c) =>
		patchFlagshipFlag(
			c,
			c.req.param("app_id"),
			c.req.param("flag_key"),
			c.req.valid("json")
		)
);

app.delete("/api/flagship/apps/:app_id/flags/:flag_key", (c) =>
	deleteFlagshipFlag(c, c.req.param("app_id"), c.req.param("flag_key"))
);

app.get("/api/flagship/apps/:app_id/evaluate", (c) =>
	evaluateFlagshipAppQuery(c, c.req.param("app_id"))
);

app.post(
	"/api/flagship/apps/:app_id/evaluate",
	validateRequestBody(zFlagshipEvaluateFlagPostData.shape.body),
	(c) => evaluateFlagshipApp(c, c.req.param("app_id"), c.req.valid("json"))
);

// ============================================================================
// Artifacts Endpoints
// ============================================================================

app.get("/api/artifacts/namespaces", (c) => listArtifactsNamespaces(c));

app.get("/api/artifacts/namespaces/:namespace", (c) =>
	getArtifactsNamespace(c, c.req.param("namespace"))
);

app.get(
	"/api/artifacts/namespaces/:namespace/repos",
	validateArtifactsQuery(zArtifactsReposListData.shape.query.unwrap()),
	(c) => listArtifactsRepos(c, c.req.param("namespace"), c.req.valid("query"))
);

app.post(
	"/api/artifacts/namespaces/:namespace/repos",
	validateArtifactsBody(
		zArtifactsReposCreateData.shape.body,
		describeRepoBodyIssue
	),
	(c) => createArtifactsRepo(c, c.req.param("namespace"), c.req.valid("json"))
);

app.get("/api/artifacts/namespaces/:namespace/repos/:name", (c) =>
	getArtifactsRepo(c, c.req.param("namespace"), c.req.param("name"))
);

app.delete("/api/artifacts/namespaces/:namespace/repos/:name", (c) =>
	deleteArtifactsRepo(c, c.req.param("namespace"), c.req.param("name"))
);

app.post(
	"/api/artifacts/namespaces/:namespace/repos/:name/fork",
	validateArtifactsBody(
		zArtifactsReposForkData.shape.body,
		describeRepoBodyIssue
	),
	(c) =>
		forkArtifactsRepo(
			c,
			c.req.param("namespace"),
			c.req.param("name"),
			c.req.valid("json")
		)
);

app.post(
	"/api/artifacts/namespaces/:namespace/repos/:name/import",
	validateArtifactsBody(
		zArtifactsReposImportData.shape.body,
		describeImportBodyIssue
	),
	(c) =>
		importArtifactsRepo(
			c,
			c.req.param("namespace"),
			c.req.param("name"),
			c.req.valid("json")
		)
);

app.get(
	"/api/artifacts/namespaces/:namespace/repos/:name/tokens",
	validateArtifactsQuery(zArtifactsRepoTokensListData.shape.query.unwrap()),
	(c) =>
		listArtifactsRepoTokens(
			c,
			c.req.param("namespace"),
			c.req.param("name"),
			c.req.valid("query")
		)
);

app.post(
	"/api/artifacts/namespaces/:namespace/tokens",
	validateArtifactsBody(
		zArtifactsTokensCreateData.shape.body,
		describeTokenBodyIssue
	),
	(c) => createArtifactsToken(c, c.req.param("namespace"), c.req.valid("json"))
);

app.delete("/api/artifacts/namespaces/:namespace/tokens/:id", (c) =>
	revokeArtifactsToken(c, c.req.param("namespace"), c.req.param("id"))
);

// ============================================================================
// Observability Endpoints
// ============================================================================

app.post(
	"/api/local/observability/query",
	validateRequestBody(zObservabilityQueryData.shape.body),
	(c) => runQuery(c, c.req.valid("json"))
);

app.post("/api/local/observability/clear", (c) => clearTraces(c));

// ============================================================================
// Scheduled Endpoints
// ============================================================================

app.post(
	"/api/local/scheduled",
	validateQuery(zLocalExplorerDispatchScheduledData.shape.query),
	validateRequestBody(zLocalExplorerDispatchScheduledData.shape.body),
	(c) => dispatchScheduledToWorker(c, c.req.valid("query"), c.req.valid("json"))
);

// ============================================================================
// Email Endpoints
// ============================================================================

const zEmailRoutingQuery = zEmailListRoutingData.shape.query
	.unwrap()
	.extend({ capture_id: z.uuid().optional() })
	.superRefine((query, context) => {
		if (query.capture_id !== undefined && query.email_id !== undefined) {
			context.addIssue({
				code: "custom",
				message: "capture_id and email_id are mutually exclusive",
			});
		}
		if (
			query.capture_id !== undefined &&
			(query.worker === undefined || query.worker.trim() === "")
		) {
			context.addIssue({
				code: "custom",
				path: ["worker"],
				message: "Worker is required with capture_id",
			});
		}
	});

const zEmailCaptureOperationQuery = z.object({
	worker: z.string().trim().min(1),
	capture_id: z.uuid(),
});

app.get("/api/local/email/routing", validateQuery(zEmailRoutingQuery), (c) => {
	const query = c.req.valid("query");
	if (query.capture_id !== undefined) {
		return getReceivedEmailByCaptureId(c, query.capture_id, query.worker ?? "");
	}
	return query.email_id === undefined
		? listReceivedEmails(c, query)
		: getReceivedEmail(c, query.email_id, query.worker);
});

app.post(
	"/api/local/email/routing/resend",
	validateQuery(zEmailCaptureOperationQuery),
	(c) => {
		const query = c.req.valid("query");
		return resendCapturedEmail(c, query.worker, query.capture_id);
	}
);

app.get(
	"/api/local/email/routing/resend/draft",
	validateQuery(zEmailCaptureOperationQuery),
	(c) => {
		const query = c.req.valid("query");
		return getResendDraft(c, query.worker, query.capture_id);
	}
);

app.post(
	"/api/local/email/routing/send",
	validateQuery(zEmailSendRoutingData.shape.query),
	validateRequestBody(zEmailSendRoutingData.shape.body),
	(c) => sendTestEmail(c, c.req.valid("json"), c.req.valid("query").worker)
);

app.get(
	"/api/local/email/sending",
	validateQuery(zEmailListSendingData.shape.query.unwrap()),
	(c) => {
		const query = c.req.valid("query");
		return query.email_id === undefined
			? listSentEmails(c, query)
			: getSentEmail(c, query.email_id, query.worker);
	}
);

// ============================================================================
// Local Workers / Dev Registry Endpoint
// ============================================================================

app.get("/api/local/workers", async (c) => {
	const loopback = c.env.MINIFLARE_LOOPBACK;
	const selfWorkerNames = c.env.LOCAL_EXPLORER_WORKER_NAMES;
	const explorerWorkerOpts = c.env.MINIFLARE_EXPLORER_WORKER_OPTS;

	try {
		const response = await loopback.fetch("http://localhost/core/dev-registry");
		const registry = await response.json<WorkerRegistry>();

		// Build local workers with their bindings
		const localWorkers: LocalExplorerWorker[] = selfWorkerNames
			.filter((name) => registry[name])
			.map((name) => {
				return {
					isSelf: true,
					name,
					...explorerWorkerOpts[name],
				};
			});

		// Aggregate with peer workers (each peer provides its own workers with bindings)
		const peerUrls = await getPeerUrlsIfAggregating(c);
		const peerResults = await Promise.all(
			peerUrls.map(async (url) => {
				const peerResponse = await fetchFromPeer(url, "/local/workers");
				if (!peerResponse?.ok) {
					return [];
				}
				try {
					const data = (await peerResponse.json()) as {
						result?: LocalExplorerWorker[];
					};
					// Mark peer workers as not self
					return (data.result ?? []).map((w) => ({ ...w, isSelf: false }));
				} catch {
					return [];
				}
			})
		);

		const allWorkers = [...localWorkers, ...peerResults.flat()];
		return c.json(wrapResponse(allWorkers));
	} catch (err) {
		const message =
			err instanceof Error ? err.message : "Failed to fetch dev registry";
		return errorResponse(500, 10000, message);
	}
});

export default app;
