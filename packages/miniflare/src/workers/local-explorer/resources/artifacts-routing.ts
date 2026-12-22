export interface NamespaceCandidate<S> {
	service: S;
	isPeer: boolean;
}

export type CandidateCallResult<R> =
	| { ok: true; outcome: R }
	| { ok: false; reason: "unreachable" | "write-failed" };

/**
 * Executes an explorer operation across ordered namespace candidates (peers
 * first, then any local fallback).
 *
 * - For read-only calls, any peer transport error falls back to the next
 *   candidate.
 * - For non-idempotent writes, when fallback candidates exist we probe the peer
 *   with a read-only `summary()` first to skip dead/incompatible peers, and we
 *   never replay a write if the peer throws after the probe.
 */
export async function callNamespaceCandidates<
	S extends { summary(): Promise<unknown> },
	R,
>(
	candidates: NamespaceCandidate<S>[],
	mode: "read" | "write",
	call: (service: S) => Promise<R>
): Promise<CandidateCallResult<R>> {
	for (let index = 0; index < candidates.length; index++) {
		const candidate = candidates[index];
		if (!candidate.isPeer) {
			return { ok: true, outcome: await call(candidate.service) };
		}
		if (mode === "write") {
			if (index < candidates.length - 1) {
				try {
					await candidate.service.summary();
				} catch {
					continue;
				}
			}
			try {
				return { ok: true, outcome: await call(candidate.service) };
			} catch {
				return { ok: false, reason: "write-failed" };
			}
		}
		try {
			return { ok: true, outcome: await call(candidate.service) };
		} catch {
			// Stale or crashed peer in the dev registry; try the next live owner or
			// local fallback for read-only calls.
		}
	}
	return { ok: false, reason: "unreachable" };
}
