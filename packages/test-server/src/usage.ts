/**
 * Reads the usage that Miniflare counts in local observability: one counter
 * per Worker and meter in the trace store's `usage` table, which the Local
 * Explorer serves through its read-only SQL route.
 */
import { CorePaths } from "miniflare";
import type { GetUsageOptions, TestServerUsage } from "./test-server";
import type { Miniflare } from "miniflare";

const QUERY_URL = `http://localhost${CorePaths.EXPLORER}/api/local/observability/query`;
const QUERY = "SELECT worker, meter, quantity FROM usage";
const POLL_MS = 25;

// Usage is timed with the real clock and timers, captured before a test can
// install fake ones with `vi.useFakeTimers()`, which would stop time.
const monotonicNow = performance.now.bind(performance);
const realSetTimeout = globalThis.setTimeout;
const wait = (ms: number) =>
	new Promise<void>((resolve) => realSetTimeout(resolve, ms));

/** Reads every counter, as it is now. */
export async function readUsageCounters(
	miniflare: Miniflare
): Promise<TestServerUsage> {
	const response = await miniflare.dispatchFetch(QUERY_URL, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ sql: QUERY }),
	});
	return parseUsage(await response.json());
}

/**
 * Reads every counter once none has changed for `quietMs`, or after
 * `timeoutMs` if they keep changing. Usage is counted from tail events, a
 * moment after the invocation that caused it.
 */
export async function readSettledUsageCounters(
	miniflare: Miniflare,
	{ quietMs = 250, timeoutMs = 5_000 }: GetUsageOptions = {}
): Promise<TestServerUsage> {
	const deadline = monotonicNow() + timeoutMs;
	let counters = await readUsageCounters(miniflare);
	let quietSince = monotonicNow();
	for (;;) {
		const now = monotonicNow();
		const quietUntil = quietSince + quietMs;
		if (now >= quietUntil || now >= deadline) {
			return counters;
		}
		await wait(Math.min(POLL_MS, quietUntil - now, deadline - now));
		const next = await readUsageCounters(miniflare);
		if (!isSameUsage(next, counters)) {
			counters = next;
			quietSince = monotonicNow();
		}
	}
}

/** Adds up usage per Worker and meter. */
export function addUsage(...usages: TestServerUsage[]): TestServerUsage {
	const total: TestServerUsage = {};
	for (const usage of usages) {
		for (const [worker, meters] of Object.entries(usage)) {
			const into = (total[worker] ??= {});
			for (const [meter, quantity] of Object.entries(meters)) {
				into[meter] = (into[meter] ?? 0) + quantity;
			}
		}
	}
	return total;
}

/** The usage counted since `baseline` was read. */
export function subtractUsage(
	counters: TestServerUsage,
	baseline: TestServerUsage
): TestServerUsage {
	const usage: TestServerUsage = {};
	for (const [worker, meters] of Object.entries(counters)) {
		for (const [meter, quantity] of Object.entries(meters)) {
			const counted = quantity - (baseline[worker]?.[meter] ?? 0);
			if (counted > 0) {
				(usage[worker] ??= {})[meter] = counted;
			}
		}
	}
	return usage;
}

function isSameUsage(a: TestServerUsage, b: TestServerUsage): boolean {
	const aWorkers = Object.keys(a);
	if (aWorkers.length !== Object.keys(b).length) {
		return false;
	}
	return aWorkers.every((worker) => {
		const aMeters = Object.entries(a[worker] ?? {});
		const bMeters = b[worker] ?? {};
		return (
			aMeters.length === Object.keys(bMeters).length &&
			aMeters.every(([meter, quantity]) => bMeters[meter] === quantity)
		);
	});
}

/** Turns the Local Explorer's `{ columns, rows }` answer into usage. */
function parseUsage(body: unknown): TestServerUsage {
	const rows =
		isRecord(body) && body.success === true && isRecord(body.result)
			? body.result.rows
			: undefined;
	if (!Array.isArray(rows)) {
		throw new Error(
			`Could not read usage from the Local Explorer: ${JSON.stringify(body)}`
		);
	}
	const usage: TestServerUsage = {};
	for (const row of rows) {
		const [worker, meter, quantity] = Array.isArray(row) ? row : [];
		if (
			typeof worker !== "string" ||
			typeof meter !== "string" ||
			typeof quantity !== "number"
		) {
			throw new Error(`Unexpected usage row: ${JSON.stringify(row)}`);
		}
		(usage[worker] ??= {})[meter] = quantity;
	}
	return usage;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}
