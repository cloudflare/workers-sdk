import assert from "node:assert";
import { createServer } from "node:http";
import { it } from "vitest";
import { checkAssetNotFound } from "./check-asset-not-found";

it.for([
	{
		name: "an empty 404 after an edge placeholder 404",
		initialStatus: 404,
		initialBody: "<h1>There is nothing here yet</h1>",
		expectedPage: undefined,
	},
	{
		name: "a custom 404 page after the same body with status 200",
		initialStatus: 200,
		initialBody: "<h1>404.html</h1>",
		expectedPage: "<h1>404.html</h1>",
	},
])(
	"waits for $name",
	async (
		{ initialStatus, initialBody, expectedPage },
		{ expect, onTestFinished }
	) => {
		const seenPaths: (string | undefined)[] = [];
		const server = createServer((request, response) => {
			seenPaths.push(request.url);
			if (seenPaths.length === 1) {
				response.writeHead(initialStatus).end(initialBody);
			} else {
				response.writeHead(404).end(expectedPage);
			}
		});
		onTestFinished(async () => {
			server.closeAllConnections();
			await server[Symbol.asyncDispose]();
		});
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", resolve);
		});
		const address = server.address();
		assert(address && typeof address !== "string");

		await checkAssetNotFound(
			expect,
			new URL(`http://127.0.0.1:${address.port}/try-404`),
			expectedPage
		);

		expect(seenPaths).toEqual(["/try-404", "/try-404"]);
	}
);
