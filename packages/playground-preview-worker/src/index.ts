import { DurableObject } from "cloudflare:workers";

interface Env {
	ASSETS: Pick<Fetcher, "fetch">;
}

function retired(): Response {
	return new Response("Workers Playground previews have been retired.", {
		status: 410,
		headers: { "Cache-Control": "no-store" },
	});
}

export default {
	fetch(request: Request, env: Env): Response | Promise<Response> {
		const url = new URL(request.url);
		if (
			url.hostname.endsWith(".cloudflarepreviews.com") ||
			(request.method !== "GET" && request.method !== "HEAD") ||
			url.pathname === "/.update-preview-token" ||
			url.pathname.startsWith("/api/") ||
			url.pathname.startsWith("/playground/api/")
		) {
			return retired();
		}

		if (
			url.pathname === "/" ||
			url.pathname === "/playground" ||
			url.pathname === "/playground/"
		) {
			url.pathname = "/index.html";
		} else if (url.pathname.startsWith("/assets/")) {
			// workers.cloudflare.com strips /playground before forwarding requests.
			url.pathname = `/playground${url.pathname}`;
		} else {
			return env.ASSETS.fetch(request);
		}
		return env.ASSETS.fetch(new Request(url, request));
	},
} satisfies ExportedHandler<Env>;

/** Keep the existing namespace available for rollback. */
export class UserSession extends DurableObject {
	fetch(): Response {
		return retired();
	}
}
