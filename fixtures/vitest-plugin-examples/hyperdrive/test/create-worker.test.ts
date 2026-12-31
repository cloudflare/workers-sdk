import { createWorker } from "cloudflare:test";
import { it } from "vitest";

it("connects through the Hyperdrive binding", async ({ expect }) => {
	await using worker = await createWorker();
	const response = await worker.fetch("https://example.com/", {
		method: "POST",
		body: "body",
	});
	expect(await response.text()).toBe("body");
});

it("connects to the binding's host and port, like database drivers do", async ({
	expect,
}) => {
	await using worker = await createWorker();
	const response = await worker.fetch("https://example.com/driver", {
		method: "POST",
		body: "body",
	});
	expect(await response.text()).toBe("body");
});
