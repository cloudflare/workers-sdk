import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import SCRIPT_RRWEB_RECORDER from "worker:browser-rendering/rrweb-recorder";
import WebSocket from "ws";

export type BrowserRecording = {
	sessionId: string;
	duration: number;
	events: Record<string, unknown[]>;
};

type StoredRecording = {
	sessionId: string;
	startTime: number;
	endTime: number;
	events: Record<string, unknown[]>;
};

export interface SessionRecording {
	saved: Promise<void>;
	stop(): Promise<void>;
	saveSync(): void;
}

const SESSION_ID_PATTERN =
	/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;

function getRecordingPath(directory: string, sessionId: string): string {
	return path.join(directory, `${sessionId}.json`);
}

async function writeJsonFile(file: string, data: unknown): Promise<void> {
	await mkdir(path.dirname(file), { recursive: true });
	const partialFile = `${file}.${randomUUID()}.partial`;
	try {
		await writeFile(partialFile, JSON.stringify(data));
		await rename(partialFile, file);
	} catch (e) {
		await rm(partialFile, { force: true }).catch(() => {});
		throw e;
	}
}

function writeJsonFileSync(file: string, data: unknown): void {
	mkdirSync(path.dirname(file), { recursive: true });
	const partialFile = `${file}.${randomUUID()}.partial`;
	try {
		writeFileSync(partialFile, JSON.stringify(data));
		renameSync(partialFile, file);
	} catch (e) {
		rmSync(partialFile, { force: true });
		throw e;
	}
}

const RECORDER_BINDING = "sendEvents";

const INITIALIZATION_DEADLINE_MS = 5_000;

const EVENT_FLUSH_TIMEOUT_MS = 500;

function isRecordedEvent(
	event: unknown
): event is { type: number; timestamp: number } {
	return (
		typeof event === "object" &&
		event !== null &&
		"type" in event &&
		typeof event.type === "number" &&
		"timestamp" in event &&
		typeof event.timestamp === "number"
	);
}

type CdpMessage = {
	id?: number;
	method?: string;
	params?: Record<string, unknown>;
	error?: { message: string };
	sessionId?: string;
};

/**
 * Record a browser session with rrweb over a second DevTools connection.
 *
 * A page opened after the recorder attaches is paused on start until the
 * recorder is injected, so rrweb records it from its first document. A page
 * that is already open is recorded only from its next navigation, as in
 * production.
 *
 * @param options.wsEndpoint The browser's DevTools WebSocket URL.
 * @param options.sessionId The Browser Run session ID, used to name the
 * recording file.
 * @param options.startTime The session's start time in milliseconds since the
 * epoch, used to compute the recording's duration.
 * @param options.directory The directory to save the recording in.
 * @returns A handle to the recording, once the recorder is attached. The
 * recording is saved when the browser closes the DevTools connection. A session
 * in which no page sent events is not saved.
 * @throws If the recorder can't attach within 5 seconds.
 */
export async function recordSession({
	wsEndpoint,
	sessionId,
	startTime,
	directory,
}: {
	wsEndpoint: string;
	sessionId: string;
	startTime: number;
	directory: string;
}): Promise<SessionRecording> {
	const socket = new WebSocket(wsEndpoint);
	const events: Record<string, unknown[]> = {};
	const pageTargets = new Map<string, string>();
	const pendingCalls = new Map<number, () => void>();
	let lastId = 0;

	function send(
		method: string,
		params: Record<string, unknown> = {},
		cdpSessionId?: string
	): number {
		const id = ++lastId;
		socket.send(
			JSON.stringify({ id, method, params, sessionId: cdpSessionId })
		);
		return id;
	}

	function call(
		method: string,
		params: Record<string, unknown>,
		cdpSessionId: string
	): Promise<void> {
		return new Promise((resolve) => {
			pendingCalls.set(send(method, params, cdpSessionId), resolve);
		});
	}

	const attached = new Promise<void>((resolve, reject) => {
		let autoAttachId: number | undefined;
		socket.once("open", () => {
			autoAttachId = send("Target.setAutoAttach", {
				autoAttach: true,
				waitForDebuggerOnStart: true,
				flatten: true,
			});
		});
		socket.on("message", (data) => {
			const message = JSON.parse(String(data)) as CdpMessage;
			const pendingCall =
				message.id === undefined ? undefined : pendingCalls.get(message.id);
			if (message.id !== undefined && pendingCall !== undefined) {
				pendingCalls.delete(message.id);
				pendingCall();
			} else if (message.id !== undefined && message.id === autoAttachId) {
				if (message.error) {
					reject(new Error(message.error.message));
				} else {
					resolve();
				}
			} else if (message.method === "Target.attachedToTarget") {
				const params = message.params as {
					sessionId: string;
					targetInfo: { targetId: string; type: string };
				};
				if (params.targetInfo.type === "page") {
					pageTargets.set(params.sessionId, params.targetInfo.targetId);
					send("Runtime.enable", {}, params.sessionId);
					send("Page.enable", {}, params.sessionId);
					send(
						"Runtime.addBinding",
						{ name: RECORDER_BINDING },
						params.sessionId
					);
					send(
						"Page.addScriptToEvaluateOnNewDocument",
						{ source: SCRIPT_RRWEB_RECORDER() },
						params.sessionId
					);
				}
				send("Runtime.runIfWaitingForDebugger", {}, params.sessionId);
			} else if (message.method === "Target.detachedFromTarget") {
				// The page's events stay under its target ID; only stop flushing it.
				const params = message.params as { sessionId: string };
				pageTargets.delete(params.sessionId);
			} else if (message.method === "Runtime.bindingCalled") {
				const params = message.params as { name: string; payload: string };
				const targetId =
					message.sessionId === undefined
						? undefined
						: pageTargets.get(message.sessionId);
				if (params.name !== RECORDER_BINDING || targetId === undefined) {
					return;
				}
				let event: unknown;
				try {
					event = JSON.parse(params.payload);
				} catch {
					return;
				}
				if (isRecordedEvent(event)) {
					(events[targetId] ??= []).push(event);
				}
			}
		});
		socket.on("error", reject);
		socket.once("close", () =>
			reject(new Error("Chrome closed the DevTools connection"))
		);
	});
	const closed = new Promise<number>((resolve) =>
		socket.once("close", () => {
			const endTime = Date.now();
			for (const pendingCall of pendingCalls.values()) {
				pendingCall();
			}
			pendingCalls.clear();
			resolve(endTime);
		})
	);

	let deadline: NodeJS.Timeout | undefined;
	try {
		await Promise.race([
			attached,
			new Promise<never>((_, reject) => {
				deadline = setTimeout(
					() =>
						reject(
							new Error(
								`Recorder did not start within ${INITIALIZATION_DEADLINE_MS}ms`
							)
						),
					INITIALIZATION_DEADLINE_MS
				);
			}),
		]);
	} catch (e) {
		socket.terminate();
		throw e;
	} finally {
		clearTimeout(deadline);
	}
	function getRecording(endTime: number): StoredRecording | undefined {
		if (Object.keys(events).length === 0) {
			return undefined;
		}
		return { sessionId, startTime, endTime, events };
	}

	let stopping: Promise<void> | undefined;
	function stop(): Promise<void> {
		stopping ??= (async () => {
			if (socket.readyState !== WebSocket.OPEN) {
				return;
			}
			let timeout: NodeJS.Timeout | undefined;
			await Promise.race([
				Promise.all(
					Array.from(pageTargets.keys(), (cdpSessionId) =>
						call("Runtime.evaluate", { expression: "0" }, cdpSessionId)
					)
				),
				new Promise((resolve) => {
					timeout = setTimeout(resolve, EVENT_FLUSH_TIMEOUT_MS);
				}),
			]);
			clearTimeout(timeout);
		})();
		return stopping;
	}

	const file = getRecordingPath(directory, sessionId);
	return {
		saved: closed.then(async (endTime) => {
			const recording = getRecording(endTime);
			if (recording !== undefined) {
				await writeJsonFile(file, recording);
			}
		}),
		stop,
		saveSync() {
			const recording = getRecording(Date.now());
			if (recording !== undefined) {
				writeJsonFileSync(file, recording);
			}
		},
	};
}

/**
 * Read a saved recording in the shape that production's recording API returns.
 *
 * @param directory The directory that recordings are saved in.
 * @param sessionId The Browser Run session ID.
 * @returns The recording, or `undefined` when the session ID isn't a UUID or no
 * recording was saved for it.
 * @throws If the recording file can't be read or is malformed.
 */
export async function readRecording(
	directory: string,
	sessionId: string
): Promise<BrowserRecording | undefined> {
	if (!SESSION_ID_PATTERN.test(sessionId)) {
		return undefined;
	}
	let contents: string;
	try {
		contents = await readFile(getRecordingPath(directory, sessionId), "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") {
			return undefined;
		}
		throw e;
	}
	const stored: unknown = JSON.parse(contents);
	if (!isStoredRecording(stored)) {
		throw new Error("The saved recording is malformed");
	}
	const { startTime, endTime, events } = stored;
	return { sessionId, duration: endTime - startTime, events };
}

function isStoredRecording(value: unknown): value is StoredRecording {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const { startTime, endTime, events } = value as Partial<
		Record<keyof StoredRecording, unknown>
	>;
	return (
		Number.isFinite(startTime) &&
		Number.isFinite(endTime) &&
		typeof events === "object" &&
		events !== null &&
		!Array.isArray(events) &&
		Object.values(events).every(Array.isArray)
	);
}
