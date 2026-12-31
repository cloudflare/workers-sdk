import type { Route } from "./config/environment";

/**
 * Get the hostname on which to run a Worker.
 *
 * The most accurate place is usually
 * `route.pattern`, as that includes any subdomains. For example:
 * ```js
 * {
 * 	pattern: foo.example.com
 * 	zone_name: example.com
 * }
 * ```
 * However, in the case of patterns that _can't_ be parsed as a hostname
 * (primarily the pattern `*/ /*`), we fall back to the `zone_name`
 * (and in the absence of that return undefined).
 * @param route
 */
export function getHostFromRoute(route: Route): string | undefined {
	let host: string | undefined;

	if (typeof route === "string") {
		host = getHostFromUrl(route);
	} else if (typeof route === "object") {
		host = getHostFromUrl(route.pattern);

		if (host === undefined && "zone_name" in route) {
			host = getHostFromUrl(route.zone_name);
		}
	}

	return host;
}

/**
 * Best-effort derivation of the Cloudflare zone name that owns a given route,
 * for use as the `CF-Worker` header value on outbound subrequests in local
 * development (see https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-worker).
 *
 * In production, `CF-Worker` is set to the zone name — for a route
 * `foo.example.com/*` on zone `example.com`, the header is `example.com`.
 * When the user has explicitly told us the zone name in their route config
 * (`zone_name`), use it. Otherwise, fall back to {@link getHostFromRoute},
 * which returns the route pattern's hostname — this is the closest local
 * approximation without performing an API lookup, and matches the behaviour
 * users see when their route's hostname is already the apex (e.g.
 * `example.com/*`).
 */
export function getZoneFromRoute(route: Route): string | undefined {
	if (typeof route === "object" && "zone_name" in route && route.zone_name) {
		return route.zone_name;
	}
	return getHostFromRoute(route);
}

type CloudflareConfigRoutes = {
	domains?: readonly (string | { hostname: string })[];
	triggers?: readonly { type: string; pattern?: string; zone?: string }[];
};

/**
 * Gets a `cloudflare.config.ts` Worker's first route, as Wrangler configs get
 * it: domains are converted to routes before fetch triggers.
 */
function getWorkerFirstRoute(
	config: CloudflareConfigRoutes
): Route | undefined {
	const domain = config.domains?.[0];
	if (domain !== undefined) {
		return typeof domain === "string" ? domain : domain.hostname;
	}

	const fetchTrigger = config.triggers?.find(
		(trigger) => trigger.type === "fetch"
	);
	if (fetchTrigger?.pattern === undefined) {
		return undefined;
	}

	return fetchTrigger.zone?.includes(".")
		? { pattern: fetchTrigger.pattern, zone_name: fetchTrigger.zone }
		: fetchTrigger.pattern;
}

/**
 * Gets the zone of a `cloudflare.config.ts` Worker's first route, as Wrangler
 * configs get it. This is the zone that Miniflare's `dev.zone` puts in the
 * `CF-Worker` header of the Worker's outgoing requests.
 *
 * @param config The Worker's domains and triggers.
 * @returns The zone, if the Worker has a route.
 */
export function getWorkerZone(
	config: CloudflareConfigRoutes
): string | undefined {
	const route = getWorkerFirstRoute(config);
	return route === undefined ? undefined : getZoneFromRoute(route);
}

/**
 * Gets the hostname of a `cloudflare.config.ts` Worker's first route, as
 * Wrangler configs get it. Miniflare's `dev.routeHostname` checks same-host
 * `/cdn-cgi/image/` sources against `allowedOrigins` as if they came from it.
 *
 * @param config The Worker's domains and triggers.
 * @returns The hostname, if the Worker has a route with one.
 */
export function getWorkerRouteHostname(
	config: CloudflareConfigRoutes
): string | undefined {
	const route = getWorkerFirstRoute(config);
	return route === undefined ? undefined : getHostnameFromRoute(route);
}

/**
 * Gets the hostname of a route, without any port.
 *
 * @param route The route.
 * @returns The hostname, if the route has one.
 */
export function getHostnameFromRoute(route: Route): string | undefined {
	const host = getHostFromRoute(route);
	return host === undefined ? undefined : new URL(`http://${host}`).hostname;
}

/**
 * Given something that resembles a URL, try to extract a host from it.
 */
export function getHostFromUrl(urlLike: string): string | undefined {
	// split off the protocol and the two slashes before the host, if any (e.g. "https://" or "//"): protocols are case-insensitive, so match "HTTP://" too
	const prefixMatch = /^(?:(https?):)?\/\//i.exec(urlLike);
	const protocol = `${prefixMatch?.[1]?.toLowerCase() ?? "http"}://`;
	const rest = prefixMatch ? urlLike.slice(prefixMatch[0].length) : urlLike;

	// the host is everything before the first "/"
	const slashIndex = rest.indexOf("/");
	const authority = slashIndex === -1 ? rest : rest.slice(0, slashIndex);
	const pathname = slashIndex === -1 ? "" : rest.slice(slashIndex);

	// if the urlLike-pattern uses a splat for the sub-domain (*.example.com) or for the root-domain (*example.com), remove the wildcard parts
	const host = authority.replace(/\*(\.)?/g, "");

	// if nothing is left of the host (e.g. `*/*`, `**/foo` or `/foo`), the pattern is only concerned with the pathname, so we cannot infer a host
	if (host === "") {
		return undefined;
	}

	// now we've done our best to make urlLike a valid url string which we can pass to `new URL()` to get the host
	// if it still isn't, return undefined to indicate we couldn't infer a host
	try {
		return new URL(protocol + host + pathname).host;
	} catch {
		return undefined;
	}
}
