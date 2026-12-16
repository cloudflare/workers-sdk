import { setTimeout } from "node:timers/promises";
import { APIError } from "@cloudflare/workers-utils";
import { fetchResult } from "../../src/cfetch";

const NAMESPACE_NOT_FOUND = 100119;
const SCRIPT_NOT_FOUND = 10092;
const PROPAGATION_TIMEOUT = 15_000;
const RETRY_INTERVAL = 500;

/**
 * Wait for a newly created dispatch namespace to be visible to deploy's script lookup.
 * An unknown script in this namespace is also a successful readiness signal.
 */
export async function waitForDispatchNamespace(
	accountId: string,
	namespace: string,
	scriptName: string,
	scriptLookup: typeof fetchResult<unknown> = fetchResult
): Promise<void> {
	const resource = `/accounts/${accountId}/workers/dispatch/namespaces/${namespace}/scripts/${scriptName}`;
	const signal = AbortSignal.timeout(PROPAGATION_TIMEOUT);
	let namespaceError: APIError | undefined;

	try {
		for (;;) {
			try {
				await scriptLookup({}, resource, {}, undefined, signal);
				return;
			} catch (error) {
				if (error instanceof APIError && error.code === SCRIPT_NOT_FOUND) {
					return;
				}
				if (
					!(error instanceof APIError) ||
					error.code !== NAMESPACE_NOT_FOUND
				) {
					throw error;
				}
				namespaceError = error;
			}
			await setTimeout(RETRY_INTERVAL, undefined, { signal });
		}
	} catch (error) {
		if (signal.aborted) {
			throw new Error(
				`Timed out waiting for dispatch namespace "${namespace}" to propagate`,
				{
					cause: namespaceError ?? error,
				}
			);
		}
		throw error;
	}
}
