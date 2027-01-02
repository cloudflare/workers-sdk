import { renderLimitedResponse } from "../../utils/limited-response";
import {
	MethodNotAllowedResponse,
	NotFoundResponse,
	NotModifiedResponse,
	OkResponse,
	PermanentRedirectResponse,
} from "../../utils/responses";
import { encodePath, handleRedirects, notFound } from "./handler";
import { addEarlyHints } from "./utils/early-hints";
import {
	attachCustomHeaders,
	getAssetHeaders,
	matchesETag,
} from "./utils/headers";
import { preserveAsset, servePreservedAsset } from "./utils/preservation-cache";
import type { Analytics } from "./analytics";
import type { Intent } from "./handler";
import type { NormalizedAssetConfig } from "./types";
import type EntrypointType from "./worker";
import type { SharedBindings } from "./worker";

type Exists = typeof EntrypointType.prototype.unstable_exists;
type GetByETag = typeof EntrypointType.prototype.unstable_getByETag;

/**
 * Serves a request with the URLs, redirects and not-found behavior of Pages.
 * Used instead of `handleRequest` when the configuration has `pages` metadata.
 */
export async function handlePagesRequest(
	request: Request,
	env: SharedBindings,
	configuration: NormalizedAssetConfig,
	exists: Exists,
	getByETag: GetByETag,
	analytics: Analytics,
	ctx: ExecutionContext
): Promise<Response> {
	// The Functions of this project are over their limit, and it opted out of
	// serving assets in their place.
	if (
		request.headers.get("Cloudflare-Pages-Error-Code") === "1046" &&
		configuration.pages?.failOpen === false
	) {
		return new Response(renderLimitedResponse(request), {
			status: 429,
			headers: { "Content-Type": "text/html" },
		});
	}

	const url = new URL(request.url);
	if (url.pathname.includes("//")) {
		// Pages ignores repeated slashes, in asset paths and in rules.
		url.pathname = url.pathname.replace(/\/+/g, "/");
		request = new Request(url, request);
	}

	const response = await getResponse(
		request,
		url,
		env,
		configuration,
		exists,
		getByETag,
		analytics,
		ctx
	);

	// Set before the custom headers, so that those can replace or remove them.
	response.headers.set("Access-Control-Allow-Origin", "*");
	response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
	if (response.headers.has("Content-Type")) {
		response.headers.set("X-Content-Type-Options", "nosniff");
	}
	if (configuration.pages?.deploymentId) {
		const { deploymentId } = configuration.pages;
		await addEarlyHints(request, response, deploymentId, ctx);
	}
	attachCustomHeaders(request, response, configuration, env);
	if (response.status === NotFoundResponse.status) {
		// Not even a custom header can make a 404 cacheable, because the next
		// deployment may have the page.
		response.headers.set("Cache-Control", "no-store");
	}
	return response;
}

async function getResponse(
	request: Request,
	url: URL,
	env: SharedBindings,
	configuration: NormalizedAssetConfig,
	exists: Exists,
	getByETag: GetByETag,
	analytics: Analytics,
	ctx: ExecutionContext
): Promise<Response> {
	const redirect = handleRedirects(
		env,
		request,
		configuration,
		url.host,
		url.pathname,
		url.search
	);
	if (redirect instanceof Response) {
		analytics.setData({ servedBy: "redirect" });
		return redirect;
	}

	if (!["GET", "HEAD"].includes(request.method.toUpperCase())) {
		analytics.setData({ servedBy: "method-not-allowed" });
		return new MethodNotAllowedResponse();
	}

	let { pathname } = redirect;
	try {
		pathname = decodeURIComponent(pathname);
	} catch {}

	const intent = await getPagesIntent(pathname, request, configuration, exists);
	if (!intent || intent.resolver === "not-found") {
		const preserved = await servePreservedAsset(request, getByETag);
		if (preserved) {
			analytics.setData({ servedBy: "asset" });
			return preserved;
		}
	}
	if (!intent) {
		analytics.setData({ servedBy: "none" });
		return new NotFoundResponse();
	}
	if (!intent.asset) {
		analytics.setData({ servedBy: "redirect" });
		// A decoded `%2F` must not turn this into a redirect to another host.
		const location = encodePath(intent.redirect).replace(/^\/+/, "/");
		return new PermanentRedirectResponse(location + url.search);
	}

	const { eTag, status } = intent.asset;
	if (status === OkResponse.status && matchesETag(request, eTag)) {
		analytics.setData({ servedBy: "not-modified" });
		return new NotModifiedResponse();
	}

	const asset = await getByETag(eTag, request);
	let contentType = asset.contentType ?? "application/octet-stream";
	if (contentType.startsWith("text/") && !contentType.includes("charset")) {
		contentType += "; charset=utf-8";
	}
	const headers = getAssetHeaders(
		{ ...intent.asset, resolver: intent.resolver },
		contentType,
		asset.cacheStatus,
		request,
		configuration
	);
	const body = request.method === "HEAD" ? null : asset.readableStream;
	analytics.setData({ cacheStatus: asset.cacheStatus });

	if (status === NotFoundResponse.status) {
		analytics.setData({ servedBy: "404-page" });
		headers.delete("ETag");
		return new NotFoundResponse(body, { headers });
	}
	if (/\..+\.pages\.dev$/.test(url.hostname)) {
		// Keep preview deployments out of search results.
		headers.set("X-Robots-Tag", "noindex");
	}
	if (intent.resolver === "not-found") {
		analytics.setData({ servedBy: "spa" });
	} else {
		analytics.setData({ servedBy: "asset" });
		ctx.waitUntil(preserveAsset(request.url, eTag, new Headers(headers)));
	}
	const response = new OkResponse(body, { headers });
	const token = configuration.pages?.analytics?.token;
	return token && contentType.startsWith("text/html")
		? addAnalytics(response, token)
		: response;
}

/** Adds the Web Analytics script to a page. */
function addAnalytics(response: Response, token: string): Response {
	response.headers.set("X-CF-Pages-Analytics", "1");
	return new HTMLRewriter()
		.on("body", {
			element(body) {
				body.append(
					`<!-- Cloudflare Pages Analytics --><script defer src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{"token": "${token}"}'></script><!-- Cloudflare Pages Analytics -->`,
					{ html: true }
				);
			},
		})
		.transform(response);
}

/**
 * Finds what to serve for a decoded path. This is close to the
 * `auto-trailing-slash` HTML handling, but redirects different paths.
 */
async function getPagesIntent(
	pathname: string,
	request: Request,
	configuration: NormalizedAssetConfig,
	exists: Exists
): Promise<Intent> {
	const findAsset = async (path: string): Promise<Intent> => {
		const eTag = await exists(path, request);
		return eTag
			? {
					asset: { eTag, status: OkResponse.status },
					redirect: null,
					resolver: "html-handling",
				}
			: null;
	};
	const redirectTo = (redirect: string): Intent => ({
		asset: null,
		redirect,
		resolver: "html-handling",
	});
	// The nearest 404.html wins. A site without one is a single-page app.
	const findNotFound = async () => {
		const page = await notFound(
			pathname,
			request,
			{ ...configuration, not_found_handling: "404-page" },
			exists
		);
		// Sent by Workers that handle missing pages themselves.
		const disableSpa =
			request.headers.get("CF-Worker") === "deprecated-pages=disable-spa-mode";
		return page || disableSpa
			? page
			: notFound(
					pathname,
					request,
					{ ...configuration, not_found_handling: "single-page-application" },
					exists
				);
	};

	if (pathname.endsWith("/")) {
		const index = await findAsset(`${pathname}index.html`);
		if (index) {
			return index;
		}
		if (pathname.endsWith("/index/")) {
			return redirectTo(pathname.slice(0, -"index/".length));
		}
		const withoutSlash = pathname.slice(0, -1);
		return (await exists(`${withoutSlash}.html`, request))
			? redirectTo(withoutSlash)
			: findNotFound();
	}

	const asset = await findAsset(pathname);
	if (asset && pathname.endsWith(".html")) {
		const withoutExtension = pathname.slice(0, -".html".length);
		if (withoutExtension.endsWith("/index")) {
			return redirectTo(withoutExtension.slice(0, -"index".length));
		}
		// Don't redirect to a path where another asset is served.
		return withoutExtension === "/" || (await exists(withoutExtension, request))
			? asset
			: redirectTo(withoutExtension);
	}
	if (asset) {
		return asset;
	}
	if (pathname.endsWith("/index")) {
		return redirectTo(pathname.slice(0, -"index".length));
	}
	const html = await findAsset(`${pathname}.html`);
	if (html) {
		return html;
	}
	return (await exists(`${pathname}/index.html`, request))
		? redirectTo(`${pathname}/`)
		: findNotFound();
}
