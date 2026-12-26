import { createWorker } from "cloudflare:test";
import { it, vi } from "vitest";
import type { Counter } from "../src/index";

it("holds a real stub to a Durable Object of the loaded Worker", async ({
	expect,
}) => {
	await using worker = await createWorker();
	const counter = worker.durableObject<Counter>("Counter", "a");
	expect(await counter.increment()).toBe(1);
	expect(await counter.increment()).toBe(2);
	expect(await counter.whoAmI()).toBe("a");
});

it("keeps storage and reruns the constructor on restart", async ({
	expect,
}) => {
	await using worker = await createWorker();
	const counter = worker.durableObject<Counter>("Counter", "a");
	await counter.increment();
	await counter.increment();
	worker.restartDurableObject("Counter", "a");
	const restarted = worker.durableObject<Counter>("Counter", "a");
	expect(await restarted.increment()).toBe(3);
});

it("gives each Worker its own Durable Objects", async ({ expect }) => {
	await using first = await createWorker();
	await using second = await createWorker();
	await first.durableObject<Counter>("Counter", "a").increment();
	expect(await second.durableObject<Counter>("Counter", "a").increment()).toBe(
		1
	);
});

it("lets the Worker reach the same Durable Object through its own binding", async ({
	expect,
}) => {
	await using worker = await createWorker();
	expect(await (await worker.fetch("/count?name=a")).text()).toBe("1");
	expect(await (await worker.fetch("/count?name=a")).text()).toBe("2");
	const counter = worker.durableObject<Counter>("Counter", "a");
	expect(await counter.increment()).toBe(3);
});

it("runs a Durable Object alarm on demand", async ({ expect }) => {
	await using worker = await createWorker();
	const counter = worker.durableObject<Counter>("Counter", "a");
	await counter.increment();
	await counter.resetLater(60_000);
	expect(await worker.runDurableObjectAlarm("Counter", "a")).toBe(true);
	expect(await counter.increment()).toBe(1);
	expect(await worker.runDurableObjectAlarm("Counter", "a")).toBe(false);
});

it("runs a Durable Object alarm when it's due", async ({ expect }) => {
	await using worker = await createWorker();
	const counter = worker.durableObject<Counter>("Counter", "a");
	await counter.increment();
	await counter.resetLater(50);
	await vi.waitUntil(async () => (await counter.increment()) === 1, {
		timeout: 2_000,
		interval: 100,
	});
});
