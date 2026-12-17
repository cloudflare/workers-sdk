declare const ROOT: string;

const landingHostname = ROOT.replaceAll("/", ".");
const publicPaths = new Set([
	"/",
	"/index.html",
	"/playground",
	"/playground/",
	// Sample Workers from the old editor reference these assets directly.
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
	fetch(request: Request): Response | Promise<Response> {
		const { hostname, pathname } = new URL(request.url);
		if (
			hostname === landingHostname &&
			(request.method === "GET" || request.method === "HEAD") &&
			(publicPaths.has(pathname) || pathname.startsWith("/playground/assets/"))
		) {
			return fetch(request);
		}
		return retired();
	},
} satisfies ExportedHandler;

/** Preserve the existing migration and stored data while disabling session traffic. */
export class UserSession {
	fetch(): Response {
		return retired();
	}
}
