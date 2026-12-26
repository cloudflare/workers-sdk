import { createWorker } from "cloudflare:test";
import { it } from "vitest";

it("runs a Workflow the Worker creates, with that Worker's env", async ({
	expect,
}) => {
	await using worker = await createWorker({ env: { GREETING: "Hola" } });
	await using flow = await worker.introspectWorkflow("GREETINGS");
	await flow.modifyAll(async (m) => {
		await m.disableSleeps();
	});

	await worker.fetch("/greet-later?name=Ada");

	const [instance] = await flow.get();
	await instance.waitForStatus("complete");
	expect(await instance.getOutput()).toEqual({ greeting: "Hola, Ada!" });
});

it("only introspects the instances its own Worker creates", async ({
	expect,
}) => {
	await using first = await createWorker({ env: { GREETING: "Hola" } });
	await using second = await createWorker({ env: { GREETING: "Ciao" } });
	await using firstFlow = await first.introspectWorkflow("GREETINGS");
	await using secondFlow = await second.introspectWorkflow("GREETINGS");
	await firstFlow.modifyAll(async (m) => {
		await m.disableSleeps();
	});
	await secondFlow.modifyAll(async (m) => {
		await m.disableSleeps();
	});

	await first.fetch("/greet-later?name=Ada");
	await second.fetch("/greet-later?name=Grace");

	const firstInstances = await firstFlow.get();
	const secondInstances = await secondFlow.get();
	expect(firstInstances).toHaveLength(1);
	expect(secondInstances).toHaveLength(1);
	await firstInstances[0].waitForStatus("complete");
	await secondInstances[0].waitForStatus("complete");
	expect(await firstInstances[0].getOutput()).toEqual({
		greeting: "Hola, Ada!",
	});
	expect(await secondInstances[0].getOutput()).toEqual({
		greeting: "Ciao, Grace!",
	});
});
