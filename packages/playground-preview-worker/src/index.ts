import { DurableObject } from "cloudflare:workers";

declare const LOCAL_DEV: boolean;

interface Env {
	ASSETS: Fetcher;
	LANDING_HOSTNAME: string;
}

const landingPaths = new Set([
	"/",
	"/index.html",
	"/playground",
	"/playground/",
]);
const publicAssets = new Set([
	"/welcome-style.css",
	"/flares.png",
	"/workers-logo.svg",
	"/workers-logo-dark.svg",
]);

function retired(): Response {
	return new Response("Workers Playground previews have been retired.", {
		status: 410,
		headers: { "Cache-Control": "no-store" },
	});
}

export default {
	fetch(request: Request, env: Env): Response | Promise<Response> {
		const url = new URL(request.url);
		const localDev =
			LOCAL_DEV &&
			(url.hostname === "localhost" ||
				url.hostname === "127.0.0.1" ||
				url.hostname === "[::1]");
		if (
			(url.hostname !== env.LANDING_HOSTNAME && !localDev) ||
			(request.method !== "GET" && request.method !== "HEAD")
		) {
			return retired();
		}
		if (landingPaths.has(url.pathname)) {
			url.pathname = "/index.html";
			return env.ASSETS.fetch(new Request(url, request));
		}
		if (
			publicAssets.has(url.pathname) ||
			url.pathname.startsWith("/playground/assets/")
		) {
			return env.ASSETS.fetch(request);
		}
		return retired();
	},
} satisfies ExportedHandler<Env>;

/** Keep the existing namespace available for rollback. */
export class UserSession extends DurableObject {
	fetch(): Response {
		return retired();
	}
}
