import { fetch } from "undici";
import { waitForLong } from "./wait-for";
import type { ExpectStatic } from "vitest";

const PROPAGATION_TIMEOUT = 20_000;
const REQUEST_TIMEOUT = 5_000;

/** Wait for the missing asset path to return the deployment's own 404 response. */
export async function checkAssetNotFound(
	expect: ExpectStatic,
	url: URL,
	expectedPage?: string
): Promise<void> {
	const deadline = AbortSignal.timeout(PROPAGATION_TIMEOUT);
	await waitForLong(
		async () => {
			const response = await fetch(url, {
				signal: AbortSignal.any([
					deadline,
					AbortSignal.timeout(REQUEST_TIMEOUT),
				]),
			});
			const body = await response.text();
			const ray = response.headers.get("cf-ray");
			const type = response.headers.get("content-type");
			const details = `GET ${url} returned HTTP ${response.status} (CF-Ray: ${ray}, Content-Type: ${type}) with body ${JSON.stringify(body.slice(0, 200))}`;
			expect(response.status, details).toBe(404);
			if (expectedPage === undefined) {
				expect(body, details).toBe("");
			} else {
				expect(body, details).toContain(expectedPage);
			}
		},
		{ timeout: PROPAGATION_TIMEOUT }
	);
}
