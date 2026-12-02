/**
 * The Workers Observability switches, which Wrangler's config and the
 * `@cloudflare/config` Worker config spell the same way.
 */
export interface ObservabilitySwitches {
	enabled?: boolean;
	logs?: { enabled?: boolean };
	traces?: { enabled?: boolean };
	issues?: { enabled?: boolean };
}

/**
 * Whether a Worker's config turns on any Workers Observability feature: logs,
 * traces or Issues. These are where a deployed Worker's stack traces are shown.
 */
export function isObservabilityEnabled(
	observability: ObservabilitySwitches | undefined
): boolean {
	return (
		observability?.enabled === true ||
		observability?.logs?.enabled === true ||
		observability?.traces?.enabled === true ||
		observability?.issues?.enabled === true
	);
}
