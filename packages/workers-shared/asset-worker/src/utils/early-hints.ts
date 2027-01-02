const LINKS =
	"link[rel~=preconnect],link[rel~=preload],link[rel~=modulepreload]";
// Browsers may not support other attributes in a `Link` header.
const LINK_ATTRIBUTES = ["rel", "as", "href"];

/**
 * Adds a `Link` header for the resources a page preloads, from which Early
 * Hints are sent. The page is parsed after it is first served, so only later
 * responses in the same deployment have the header.
 */
export async function addEarlyHints(
	request: Request,
	response: Response,
	deploymentId: string,
	ctx: ExecutionContext
): Promise<void> {
	const eTag = response.headers.get("ETag")?.replaceAll('"', "");
	if (!eTag || !response.headers.get("Content-Type")?.startsWith("text/html")) {
		return;
	}

	const cache = await caches.open(`eh:${deploymentId}`);
	const key = `${new URL(request.url).origin}/${eTag}`;
	const cached = await cache.match(key);
	const link = cached?.headers.get("Link");
	if (link) {
		response.headers.set("Link", link);
	}
	if (cached || request.method === "HEAD") {
		return;
	}

	const page = response.clone();
	ctx.waitUntil(
		(async () => {
			const headers = new Headers({ "Cache-Control": "max-age=2592000" });
			for (const value of await getLinks(page, request.url)) {
				headers.append("Link", value);
			}
			await cache.put(key, new Response(null, { headers }));
		})()
	);
}

async function getLinks(page: Response, url: string): Promise<string[]> {
	const links: { href: string; params: string }[] = [];
	let base: string | null = null;
	await new HTMLRewriter()
		.on("base[href]", {
			element(element) {
				base ??= element.getAttribute("href");
			},
		})
		.on(LINKS, {
			element(element) {
				const href = element.getAttribute("href");
				const as = element.getAttribute("as");
				const isSupported = [...element.attributes].every(([name = ""]) =>
					LINK_ATTRIBUTES.includes(name)
				);
				if (isSupported && href && !href.startsWith("data:")) {
					const rel = `rel="${element.getAttribute("rel")}"`;
					links.push({ href, params: as ? `${rel}; as=${as}` : rel });
				}
			},
		})
		.transform(page)
		.text();

	return links.map(({ href, params }) => {
		const resolved =
			base === null
				? href
				: (URL.parse(href, URL.parse(base, url) ?? url)?.href ?? href);
		return `<${resolved}>; ${params}`;
	});
}
