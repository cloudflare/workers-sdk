declare module "undici/lib/web/fetch/request.js" {
	import type { Dispatcher, Request as UndiciRequest } from "undici";

	export const Request: typeof UndiciRequest;
	export function getRequestDispatcher(
		request: UndiciRequest
	): Dispatcher | undefined;
}
