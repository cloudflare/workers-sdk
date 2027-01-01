// General-purpose outbound interceptor for user Workers.
//
// This Worker sits at the top of every user Worker's `globalOutbound` chain and
// applies a small pipeline to outbound `fetch()`es before they continue down to
// the previous outbound (the user's `outboundService`, or the internet):
//
//   1. `stripCfConnectingIp` — removes the `CF-Connecting-IP` header and sets
//      `CF-Worker`, matching production edge behaviour. Toggled by the public
//      `stripCfConnectingIp` Miniflare option.
//   2. `Accept-Encoding` — negotiates with the origin separately from the
//      user Worker, like Cloudflare's production proxy.
//   3. `cf.image` — when a request carries `cf.image` transform options
//      (`fetch(url, { cf: { image: { ... } } })`), the origin image is fetched
//      and transformed locally via Sharp, mirroring the production
//      "transform via Workers" feature. This is always on.

import { Duplex } from "node:stream";
import { createBrotliDecompress, createGunzip } from "node:zlib";
import { LogLevel, SharedHeaders } from "miniflare:shared";
import { CoreBindings, CoreHeaders } from "./constants";
import type { RequestInitCfPropertiesImage } from "@cloudflare/workers-types/experimental";

interface Env {
	CF_WORKER_ZONE: string;
	STRIP_CF_CONNECTING_IP: boolean;
	BROTLI_CONTENT_ENCODING: boolean;
	[CoreBindings.SERVICE_LOOPBACK]: Fetcher;
}

const RESIZING_VIA_TOKEN = "image-resizing";

let warnedLowFidelity = false;

export default {
	async fetch(request, env: Env) {
		const image = (
			request.cf as { image?: RequestInitCfPropertiesImage } | undefined
		)?.image;

		const hasImageOptions =
			image !== undefined &&
			image !== null &&
			typeof image === "object" &&
			Object.keys(image).length > 0;

		const acceptEncoding = request.headers.get("Accept-Encoding");
		const originEncoding = originAcceptEncoding(request, env);
		const headers = outboundHeaders(
			request,
			env,
			originEncoding,
			acceptEncoding
		);
		if (!hasImageOptions) {
			const response = await (headers
				? fetch(request, { headers })
				: fetch(request));
			return originEncoding === undefined
				? response
				: negotiateResponseEncoding(response, acceptEncoding);
		}

		return resizeImage(
			request,
			env,
			image,
			headers ?? new Headers(request.headers)
		);
	},
} satisfies ExportedHandler<Env>;

function originAcceptEncoding(request: Request, env: Env): string | undefined {
	// A request with `MF-Original-URL` goes to a Miniflare entry worker, such as
	// wrangler's dev proxy forwarding the browser's request to the user Worker.
	// That stands in for the client, so its `Accept-Encoding` goes on as it is.
	if (request.headers.has(CoreHeaders.ORIGINAL_URL)) {
		return undefined;
	}
	if (!env.BROTLI_CONTENT_ENCODING || !request.url.startsWith("https:")) {
		return "gzip";
	}
	return request.method === "GET" && request.headers.has("Range")
		? undefined
		: "gzip, br";
}

function outboundHeaders(
	request: Request,
	env: Env,
	originEncoding: string | undefined,
	acceptEncoding: string | null
): Headers | undefined {
	if (
		!env.STRIP_CF_CONNECTING_IP &&
		(originEncoding === undefined || originEncoding === acceptEncoding)
	) {
		return undefined;
	}
	const headers = new Headers(request.headers);
	if (env.STRIP_CF_CONNECTING_IP) {
		headers.delete("CF-Connecting-IP");
		headers.set("CF-Worker", env.CF_WORKER_ZONE);
	}
	if (originEncoding !== undefined) {
		headers.set("Accept-Encoding", originEncoding);
	}
	return headers;
}

function negotiateResponseEncoding(
	response: Response,
	acceptEncoding: string | null
): Response {
	const originCoding = response.headers.get("Content-Encoding");
	const coding = originCoding?.trim().toLowerCase();
	if (
		response.body === null ||
		response.status === 206 ||
		(coding !== "gzip" && coding !== "br") ||
		acceptsResponseEncoding(acceptEncoding, coding)
	) {
		return response;
	}
	const body =
		originCoding === coding
			? response.body
			: decodeOriginBody(response.body, coding);
	const decoded = new Response(body, response);
	decoded.headers.delete("Content-Encoding");
	decoded.headers.delete("Content-Length");
	return decoded;
}

function decodeOriginBody(
	body: ReadableStream<Uint8Array>,
	coding: "br" | "gzip"
) {
	const { readable, writable } = Duplex.toWeb(
		coding === "br" ? createBrotliDecompress() : createGunzip()
	) as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
	const abort = new AbortController();
	const reader = readable.getReader();
	const originDone = body.pipeTo(writable, { signal: abort.signal }).then(
		() => ({ ok: true }) as const,
		(error: unknown) => ({ ok: false, error }) as const
	);
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			const result = await reader.read();
			if (!result.done) {
				controller.enqueue(result.value);
				return;
			}
			const origin = await originDone;
			if (!origin.ok) {
				throw origin.error;
			}
			controller.close();
		},
		cancel(reason) {
			abort.abort(reason);
			return reader.cancel(reason);
		},
	});
}

function acceptsResponseEncoding(
	acceptEncoding: string | null,
	coding: "gzip" | "br"
): boolean {
	return (
		acceptEncoding?.split(",").some((entry) => {
			const [token, ...parameters] = entry.toLowerCase().split(";");
			const name = token.trim();
			return (
				(name === coding || (coding === "gzip" && name === "x-gzip")) &&
				!parameters.some((parameter) =>
					/^\s*q\s*=\s*0(?:\.0{0,3})?\s*$/.test(parameter)
				)
			);
		}) ?? false
	);
}

async function resizeImage(
	request: Request,
	env: Env,
	image: RequestInitCfPropertiesImage,
	headers: Headers
): Promise<Response> {
	const via = headers.get("via");
	headers.set(
		"via",
		via ? `${via}, ${RESIZING_VIA_TOKEN}` : RESIZING_VIA_TOKEN
	);

	const originResponse = await fetch(request, { headers });

	if (!originResponse.ok) {
		return originResponse;
	}

	const source = await originResponse.arrayBuffer();

	const form = new FormData();
	form.append("image", new Blob([source]));
	form.append("options", JSON.stringify(image));

	const transformRequest = new Request("http://localhost/cf-image", {
		method: "POST",
		body: form,
	});
	transformRequest.headers.set(
		CoreHeaders.CUSTOM_FETCH_SERVICE,
		CoreBindings.IMAGES_FETCH_SERVICE
	);

	const transformed =
		await env[CoreBindings.SERVICE_LOOPBACK].fetch(transformRequest);

	// If Sharp can't transform the image return the origin image with Cf-Resized error
	if (!transformed.ok) {
		const responseHeaders = new Headers(originResponse.headers);
		responseHeaders.delete("content-encoding");
		responseHeaders.delete("content-length");
		const cfResized = transformed.headers.get("cf-resized");
		if (cfResized) {
			responseHeaders.set("cf-resized", cfResized);
		}
		return new Response(source, {
			status: originResponse.status,
			headers: responseHeaders,
		});
	}

	await warnLowFidelityOnce(env);
	return transformed;
}

async function warnLowFidelityOnce(env: Env): Promise<void> {
	if (warnedLowFidelity) {
		return;
	}
	warnedLowFidelity = true;
	await env[CoreBindings.SERVICE_LOOPBACK].fetch("http://localhost/core/log", {
		method: "POST",
		headers: { [SharedHeaders.LOG_LEVEL]: LogLevel.WARN.toString() },
		body: "Local cf.image transforms are a low-fidelity mock; only resize, rotate, flip, blur, sharpen, and format conversion are applied. Deploy to preview the full transformation.",
	});
}
