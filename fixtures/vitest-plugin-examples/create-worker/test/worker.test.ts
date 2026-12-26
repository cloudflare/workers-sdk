import { setupNetwork } from "@msw/cloudflare";
// Everything that involves a handler goes through `createWorker()`, which loads
// the Worker into its own isolate and calls it the way the platform does.
import { createWorker } from "cloudflare:test";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeAll, it } from "vitest";
import type { Greeter } from "../src/index";

const network = setupNetwork();
beforeAll(() => network.enable());
afterEach(() => network.resetHandlers());
afterAll(() => network.disable());

it("greets with the configured greeting", async ({ expect }) => {
	await using worker = await createWorker();
	const response = await worker.fetch("/greet?name=Ada");
	expect(await response.text()).toBe("Hello, Ada!");
});

it("uses a different greeting for this Worker only", async ({ expect }) => {
	await using worker = await createWorker({ env: { GREETING: "Bonjour" } });
	const response = await worker.fetch("/greet?name=Ada");
	expect(await response.text()).toBe("Bonjour, Ada!");
});

it("builds the Worker with the project's Vite config", async ({ expect }) => {
	await using worker = await createWorker();
	const response = await worker.fetch("/version");
	expect(await response.text()).toBe("1.2.3");
});

it("sends outbound requests to the test's handler", async ({ expect }) => {
	await using worker = await createWorker({
		outbound: (request) =>
			new Response(
				request.url === "https://weather.example.com/today" ? "sunny" : "?"
			),
	});
	const response = await worker.fetch("/weather");
	expect(await response.text()).toBe("Today: sunny");
});

it("applies the test's request mocks by default", async ({ expect }) => {
	network.use(
		http.get("https://weather.example.com/today", () =>
			HttpResponse.text("rainy")
		)
	);
	await using worker = await createWorker();
	const response = await worker.fetch("/weather");
	expect(await response.text()).toBe("Today: rainy");
});

it("runs the nightly job", async ({ expect }) => {
	await using worker = await createWorker();
	expect(await worker.scheduled({ cron: "0 0 * * *" })).toEqual({
		outcome: "ok",
		noRetry: false,
	});
});

it("acks string messages and retries the rest", async ({ expect }) => {
	await using worker = await createWorker();
	const result = await worker.queue<unknown>("jobs", [
		{ id: "a", body: "hello" },
		{ id: "b", body: { not: "a string" } },
	]);
	expect(result.explicitAcks).toEqual(["a"]);
	expect(result.retryMessages).toEqual([{ msgId: "b" }]);
});

it("calls a named entrypoint with props", async ({ expect }) => {
	await using worker = await createWorker();
	const greeter = worker.entrypoint<Greeter>("Greeter", {
		props: { tenant: "acme" },
	});
	expect(await greeter.greet("Ada")).toBe("Hello, Ada! (from acme)");
});
