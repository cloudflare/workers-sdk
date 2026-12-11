import { CoreBindings } from "../../core";
import { fetchFromPeer, getPeerUrlsIfAggregating } from "../aggregation";
import type { AppContext } from "../common";

const READ_ERROR_CODE = 2000;

function browserRunResponse(
	status: number,
	body:
		| { success: true; result: unknown }
		| { success: false; code: number; message: string }
): Response {
	return Response.json(
		body.success
			? body
			: {
					success: false,
					errors: [{ code: body.code, message: body.message }],
				},
		{ status }
	);
}

type PeerBody = {
	success?: unknown;
	result?: { sessionId?: unknown } | null;
	errors?: { code?: unknown }[];
} | null;

async function getPeerRecording(
	peer: string,
	sessionId: string
): Promise<Response | undefined> {
	const response = await fetchFromPeer(
		peer,
		`/browser-rendering/recording/${encodeURIComponent(sessionId)}`
	);
	if (response === null) {
		return undefined;
	}
	const body = (await response.json().catch(() => null)) as PeerBody;
	if (
		response.status === 200 &&
		body?.success === true &&
		body.result?.sessionId === sessionId
	) {
		return Response.json(body);
	}
	if (
		response.status === 500 &&
		body?.success === false &&
		body.errors?.[0]?.code === READ_ERROR_CODE
	) {
		return Response.json(body, { status: 500 });
	}
	return undefined;
}

export async function getBrowserRecording(
	c: AppContext,
	sessionId: string
): Promise<Response> {
	try {
		const url = new URL("http://localhost/browser/recording");
		url.searchParams.set("sessionId", sessionId);
		const local = await c.env[CoreBindings.SERVICE_LOOPBACK].fetch(url);
		if (local.ok) {
			return browserRunResponse(200, {
				success: true,
				result: await local.json(),
			});
		}
		if (local.status === 500) {
			return readErrorResponse(await local.text());
		}

		const peerResponses = await Promise.all(
			(await getPeerUrlsIfAggregating(c)).map((peer) =>
				getPeerRecording(peer, sessionId)
			)
		);
		return (
			peerResponses.find((response) => response?.status === 200) ??
			peerResponses.find((response) => response !== undefined) ??
			browserRunResponse(404, {
				success: false,
				code: 1001,
				message: "Recording not found",
			})
		);
	} catch (e) {
		// Production reports any failure with the same body, rather than the
		// explorer's generic error envelope.
		return readErrorResponse(e instanceof Error ? e.message : String(e));
	}
}

function readErrorResponse(message: string): Response {
	return browserRunResponse(500, {
		success: false,
		code: READ_ERROR_CODE,
		message: `Failed to get recording: ${message}`,
	});
}
