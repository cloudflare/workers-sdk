/**
 * Route patterns to telemetry names mapping.
 * Order matters - more specific patterns must come first.
 */
const ROUTE_PATTERNS: [RegExp, string][] = [
	[/^\/storage\/kv\/namespaces\/[^/]+\/bulk\/delete$/, "kv.bulk_delete"],
	[/^\/storage\/kv\/namespaces\/[^/]+\/bulk\/get$/, "kv.bulk_get"],
	[/^\/storage\/kv\/namespaces\/[^/]+\/bulk$/, "kv.bulk_write"],
	[/^\/storage\/kv\/namespaces\/[^/]+\/values\/[^/]+$/, "kv.value"],
	[/^\/storage\/kv\/namespaces\/[^/]+\/keys$/, "kv.keys"],
	[/^\/storage\/kv\/namespaces$/, "kv.namespaces"],
	[/^\/d1\/database\/[^/]+\/raw$/, "d1.query"],
	[/^\/d1\/database$/, "d1.databases"],
	[/^\/workers\/durable_objects\/namespaces\/[^/]+\/query$/, "do.query"],
	[/^\/workers\/durable_objects\/namespaces\/[^/]+\/objects$/, "do.objects"],
	[/^\/workers\/durable_objects\/namespaces$/, "do.namespaces"],
	[/^\/r2\/buckets\/[^/]+\/objects\/.+$/, "r2.object"],
	[/^\/r2\/buckets\/[^/]+\/objects$/, "r2.objects"],
	[/^\/r2\/buckets\/[^/]+$/, "r2.bucket"],
	[/^\/r2\/buckets$/, "r2.buckets"],
	[
		/^\/workflows\/[^/]+\/instances\/batch\/delete$/,
		"workflows.instances.batch_delete",
	],
	[
		/^\/workflows\/[^/]+\/instances\/[^/]+\/events\/[^/]+$/,
		"workflows.instance.event",
	],
	[
		/^\/workflows\/[^/]+\/instances\/[^/]+\/status$/,
		"workflows.instance.status",
	],
	[/^\/workflows\/[^/]+\/instances\/[^/]+$/, "workflows.instance"],
	[/^\/workflows\/[^/]+\/instances$/, "workflows.instances"],
	[/^\/workflows\/[^/]+$/, "workflows.details"],
	[/^\/workflows$/, "workflows.list"],
	[/^\/flagship\/apps\/[^/]+\/flags\/[^/]+$/, "flagship.flag"],
	[/^\/flagship\/apps\/[^/]+\/flags$/, "flagship.flags"],
	[/^\/flagship\/apps\/[^/]+\/evaluate$/, "flagship.evaluate"],
	[/^\/flagship\/apps$/, "flagship.apps"],
	[
		/^\/artifacts\/namespaces\/[^/]+\/repos\/[^/]+\/tokens$/,
		"artifacts.repo.tokens",
	],
	[
		/^\/artifacts\/namespaces\/[^/]+\/repos\/[^/]+\/fork$/,
		"artifacts.repo.fork",
	],
	[
		/^\/artifacts\/namespaces\/[^/]+\/repos\/[^/]+\/import$/,
		"artifacts.repo.import",
	],
	[/^\/artifacts\/namespaces\/[^/]+\/repos\/[^/]+$/, "artifacts.repo"],
	[/^\/artifacts\/namespaces\/[^/]+\/repos$/, "artifacts.repos"],
	[/^\/artifacts\/namespaces\/[^/]+\/tokens\/[^/]+$/, "artifacts.token"],
	[/^\/artifacts\/namespaces\/[^/]+\/tokens$/, "artifacts.tokens"],
	[/^\/artifacts\/namespaces\/[^/]+$/, "artifacts.namespace"],
	[/^\/artifacts\/namespaces$/, "artifacts.namespaces"],
	[/^\/browser-rendering\/recording\/[^/]+$/, "browser_rendering.recording"],
	[/^\/local\/observability\/query$/, "observability.query"],
	[/^\/local\/observability\/clear$/, "observability.clear"],
	[/^\/local\/email\/routing\/resend\/draft$/, "email.routing.resend.draft"],
	[/^\/local\/email\/routing\/resend$/, "email.routing.resend"],
	[/^\/local\/scheduled$/, "scheduled.dispatch"],
	[/^\/local\/email\/routing\/send$/, "email.routing.send"],
	[/^\/local\/email\/routing$/, "email.routing.list"],
	[/^\/local\/email\/sending$/, "email.sending.list"],
	[/^\/local\/workers$/, "local.workers"],
];

/**
 * Convert API path to sanitized route name.
 * Strips IDs and converts to dot notation.
 */
export function getRouteName(path: string): string {
	// Remove /cdn-cgi/local/explorer/api prefix
	const apiPath = path.replace(/^\/cdn-cgi\/local\/explorer\/api/, "");

	for (const [pattern, name] of ROUTE_PATTERNS) {
		if (pattern.test(apiPath)) {
			return name;
		}
	}

	return "unknown";
}
