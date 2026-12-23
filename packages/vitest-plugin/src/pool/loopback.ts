import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Response } from "miniflare";
import { handleCreateWorkerRequest } from "./create-worker";
import { isFileNotFoundError } from "./helpers";
import type { CreateWorkerSource } from "./create-worker";
import type { Awaitable, Miniflare, Request } from "miniflare";

// Based on https://github.com/vitest-dev/vitest/blob/v4.0.18/packages/snapshot/src/env/node.ts
async function handleSnapshotRequest(
	request: Request,
	url: URL
): Promise<Response> {
	const filePath = url.searchParams.get("path");
	if (filePath === null) {
		return new Response(null, { status: 400 });
	}

	if (request.method === "POST" /* prepareDirectory */) {
		await fs.mkdir(filePath, { recursive: true });
		return new Response(null, { status: 204 });
	}

	if (request.method === "PUT" /* saveSnapshotFile */) {
		const snapshot = await request.arrayBuffer();
		await fs.mkdir(path.dirname(filePath), { recursive: true });
		await fs.writeFile(filePath, new Uint8Array(snapshot));
		return new Response(null, { status: 204 });
	}

	if (request.method === "GET" /* readSnapshotFile */) {
		try {
			return new Response(await fs.readFile(filePath));
		} catch (e) {
			if (!isFileNotFoundError(e)) {
				throw e;
			}
			return new Response(null, { status: 404 });
		}
	}

	if (request.method === "DELETE" /* removeSnapshotFile */) {
		try {
			await fs.unlink(filePath);
		} catch (e) {
			if (!isFileNotFoundError(e)) {
				throw e;
			}
		}
		return new Response(null, { status: 204 });
	}

	return new Response(null, { status: 405 });
}

// Based on https://github.com/vitest-dev/vitest/blob/v5.0.0/packages/coverage-istanbul/src/commands.ts
async function handleCoverageRequest(
	request: Request,
	coverageFilesDirectory: string
): Promise<Response> {
	if (request.method !== "POST") {
		return new Response(null, { status: 405 });
	}

	const filePath = path.join(
		coverageFilesDirectory,
		`coverage-${randomUUID()}.json`
	);
	await fs.writeFile(filePath, new Uint8Array(await request.arrayBuffer()));
	return new Response(filePath);
}

export async function listDurableObjectIds(
	request: Request,
	mf: Miniflare,
	url: URL
): Promise<Response> {
	if (request.method !== "GET") {
		return new Response(null, { status: 405 });
	}

	const className = url.searchParams.get("class_name");
	if (className === null) {
		return new Response(null, { status: 400 });
	}

	const workerName = url.searchParams.get("worker_name") ?? undefined;
	const ids = await mf.listDurableObjectIds(className, workerName);
	return Response.json(ids);
}

/**
 * Creates the Node-side loopback service used by the Vitest runner Worker.
 *
 * @param coverageFilesDirectory Where Istanbul coverage files are written.
 * @param getCreateWorkerSource Returns the bundle `createWorker()` loads.
 * @returns The loopback request handler.
 */
export function createLoopbackHandler(
	coverageFilesDirectory: string,
	getCreateWorkerSource: () => Promise<CreateWorkerSource>
) {
	return function handleLoopbackRequest(
		request: Request,
		mf: Miniflare
	): Awaitable<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/snapshot") {
			return handleSnapshotRequest(request, url);
		}
		if (url.pathname === "/coverage") {
			return handleCoverageRequest(request, coverageFilesDirectory);
		}
		if (url.pathname === "/durable-objects") {
			return listDurableObjectIds(request, mf, url);
		}
		if (url.pathname === "/create-worker") {
			return handleCreateWorkerRequest(getCreateWorkerSource);
		}
		return new Response(null, { status: 404 });
	};
}
