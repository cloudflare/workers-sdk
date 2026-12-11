import { WorkerEntrypoint } from "cloudflare:workers";
import workerdUnsafe from "workerd:unsafe";
import { INTROSPECT_SQLITE_METHOD } from "../../plugins/core/constants";
import {
	DEV_CONTROL_QUEUE_BINDING_PREFIX,
	getDevControlDurableObjectBindingName,
	getDevControlWorkflowBindingName,
} from "../../shared/dev-control";
import { QUEUE_RESET_PATH, QUEUE_RESET_REASON } from "../queues/constants";
import { CoreBindings } from "./constants";
import type { IntrospectSqliteMethod } from "../../plugins/core/constants";
import type {
	DevControl as DevControlInterface,
	DurableObjectIdentifier,
	DurableObjectEvictionOptions,
	DurableObjectStorageOperationOptions,
	ResetStorageOptions,
} from "../../shared/dev-control";
import type { EmailStoreService } from "../email/storage";
import type {
	DurableObjectNamespace,
	DurableObjectStub,
	Fetcher,
	SqlStorageValue,
} from "@cloudflare/workers-types/experimental";

type WorkflowBinding = {
	unsafeDeletePersistedInstance(
		hexId: string,
		options: { waitAfterAbort: boolean }
	): Promise<boolean>;
};

type IntrospectableDurableObjectStub = DurableObjectStub & {
	[INTROSPECT_SQLITE_METHOD]: IntrospectSqliteMethod;
};

function isDurableObjectNamespace(
	binding: unknown
): binding is DurableObjectNamespace {
	return (
		typeof binding === "object" &&
		binding !== null &&
		"idFromName" in binding &&
		typeof binding.idFromName === "function" &&
		"idFromString" in binding &&
		typeof binding.idFromString === "function" &&
		"get" in binding &&
		typeof binding.get === "function"
	);
}

function getDurableObjectStub(
	env: Record<string, unknown>,
	scriptName: string,
	className: string,
	identifier: DurableObjectIdentifier
): IntrospectableDurableObjectStub {
	const bindingName = getDevControlDurableObjectBindingName(
		scriptName,
		className
	);
	const namespace = env[bindingName];

	if (!isDurableObjectNamespace(namespace)) {
		throw new TypeError(
			`Expected Durable Object namespace binding for ${scriptName}:${className}`
		);
	}

	const id =
		identifier.id === undefined
			? namespace.idFromName(identifier.name)
			: namespace.idFromString(identifier.id);

	return namespace.get(id) as IntrospectableDurableObjectStub;
}

export default class DevControl
	extends WorkerEntrypoint<Record<string, unknown>>
	implements DevControlInterface
{
	async evictDurableObject(
		scriptName: string,
		className: string,
		options: DurableObjectEvictionOptions
	): Promise<void> {
		const stub = getDurableObjectStub(this.env, scriptName, className, options);

		await workerdUnsafe.evict(stub, {
			webSockets: options.webSockets,
		});
	}

	async execDurableObjectSql<Row extends Record<string, SqlStorageValue>>(
		scriptName: string,
		className: string,
		options: DurableObjectStorageOperationOptions
	): Promise<Row[]> {
		const stub = getDurableObjectStub(this.env, scriptName, className, options);

		const [result] = await stub[INTROSPECT_SQLITE_METHOD]([
			{ sql: options.query, params: options.bindings },
		]);

		if (result === undefined) {
			throw new Error("Durable Object SQLite query did not return a result.");
		}

		const columns = result.columns ?? [];
		const rawRows = result.rows ?? [];
		const rows = rawRows.map((rawRow) => {
			return Object.fromEntries(
				columns.map((column, index) => [column, rawRow[index]])
			) as Row;
		});

		return rows;
	}

	async resetStorage({
		workflowInstances,
	}: ResetStorageOptions): Promise<void> {
		// Workflow instances, queued messages and stored emails are held in
		// objects that are never evicted, so `deleteAllDurableObjects()` skips
		// them. Clear them first, so they can't write to storage after it's
		// deleted.
		const workflowDeletes = Object.entries(workflowInstances).flatMap(
			([workflowName, hexIds]) => {
				const workflow = this.env[
					getDevControlWorkflowBindingName(workflowName)
				] as WorkflowBinding;
				return hexIds.map((hexId) =>
					workflow.unsafeDeletePersistedInstance(hexId, {
						waitAfterAbort: false,
					})
				);
			}
		);
		const queueResets = Object.entries(this.env)
			.filter(([name]) => name.startsWith(DEV_CONTROL_QUEUE_BINDING_PREFIX))
			.map(([, queue]) =>
				(queue as Fetcher)
					.fetch(`http://localhost${QUEUE_RESET_PATH}`, { method: "POST" })
					.catch((error: unknown) => {
						// The broker restarts, which fails the request
						if (
							!(error instanceof Error && error.message === QUEUE_RESET_REASON)
						) {
							throw error;
						}
					})
			);
		await Promise.all([
			...workflowDeletes,
			...queueResets,
			(this.env[CoreBindings.SERVICE_EMAIL_STORE] as EmailStoreService).clear(),
		]);

		await workerdUnsafe.deleteAllDurableObjects();
	}
}
