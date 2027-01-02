import { NotModifiedResponse } from "../../../utils/responses";
import { matchesETag } from "./headers";
import type EntrypointType from "../worker";

// Shared with other code that serves Pages, as is the format of its entries:
// the ETag as the body, and the headers to serve the asset with.
const CACHE_NAME = "assetPreservationCacheV2";
const WEEK_IN_SECONDS = 604_800;
const DAY_IN_SECONDS = 86_400;

/**
 * Remembers for a week which asset a URL served. Clients that loaded a page
 * before a deployment can then still load assets that the deployment removed.
 */
export async function preserveAsset(
	url: string,
	eTag: string,
	headers: Headers
): Promise<void> {
	const cache = await caches.open(CACHE_NAME);
	const preserved = await cache.match(url);
	const preservedETag = await preserved?.text();
	const age = Number(preserved?.headers.get("Age"));
	// Jitter keeps assets that were first served together from expiring together.
	const refreshAge = DAY_IN_SECONDS * (1 + Math.random() / 2);
	if (preservedETag === eTag && age < refreshAge) {
		return;
	}

	const response = new Response(eTag, { headers });
	response.headers.set("Cache-Control", `public, s-maxage=${WEEK_IN_SECONDS}`);
	response.headers.set("X-Robots-Tag", "noindex");
	await cache.put(url, response);
}

/** Serves the asset that this URL served in an earlier deployment, if any. */
export async function servePreservedAsset(
	request: Request,
	getByETag: typeof EntrypointType.prototype.unstable_getByETag
): Promise<Response | null> {
	try {
		const cache = await caches.open(CACHE_NAME);
		const preserved = await cache.match(request.url);
		const eTag = await preserved?.text();
		if (!eTag) {
			return null;
		}
		if (matchesETag(request, eTag)) {
			return new NotModifiedResponse();
		}
		const { readableStream } = await getByETag(eTag, request);
		return new Response(readableStream, preserved);
	} catch (err) {
		// The asset may be gone from storage. Treat it as missing.
		console.error("could not serve a preserved asset", err);
		return null;
	}
}
