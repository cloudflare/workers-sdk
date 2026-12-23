// The Worker's local KV, D1 and R2 bindings work as they do in production,
// and any binding can be replaced with a live fake for one Worker.
import { createWorker } from "cloudflare:test";
import { it, vi } from "vitest";

it("uses the local KV namespace", async ({ expect }) => {
	await using worker = await createWorker();
	await worker.fetch("/remember?key=colour&value=orange");
	expect(await (await worker.fetch("/cached?key=colour")).text()).toBe(
		"orange"
	);
});

it("waits for waitUntil() work before fetch() resolves", async ({ expect }) => {
	await using worker = await createWorker();
	// The Worker responds before storing the value in the background
	const response = await worker.fetch("/remember?key=greeting&value=hi");
	expect(response.status).toBe(202);
	expect(await (await worker.fetch("/cached?key=greeting")).text()).toBe("hi");
});

it("uses the local D1 database", async ({ expect }) => {
	await using worker = await createWorker();
	await worker.fetch("/notes", { method: "POST", body: "first" });
	await worker.fetch("/notes", { method: "POST", body: "second" });
	const response = await worker.fetch("/notes");
	expect(await response.json()).toEqual(["first", "second"]);
});

it("uses the local R2 bucket", async ({ expect }) => {
	await using worker = await createWorker();
	await worker.fetch("/files/hello.txt", {
		method: "PUT",
		headers: { "Content-Type": "text/plain" },
		body: "Hello, R2!",
	});
	const response = await worker.fetch("/files/hello.txt");
	expect(await response.text()).toBe("Hello, R2!");
	expect(response.headers.get("Content-Type")).toBe("text/plain");
	expect(response.headers.get("ETag")).toMatch(/^"/);
});

it("replaces a binding with a live fake", async ({ expect }) => {
	const get = vi.fn(async (key: string) => `fake value for ${key}`);
	await using worker = await createWorker({ env: { CACHE: { get } } });
	const response = await worker.fetch("/cached?key=colour");
	expect(await response.text()).toBe("fake value for colour");
	expect(get).toHaveBeenCalledWith("colour");
});
