import { createWorker, introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { it } from "vitest";

it("runs a Workflow the loaded Worker creates, with that Worker's env", async ({
	expect,
}) => {
	await using introspector = await introspectWorkflow(env.GREETINGS);
	await introspector.modifyAll(async (m) => {
		await m.disableSleeps();
	});

	await using worker = await createWorker({ env: { GREETING: "Hola" } });
	const response = await worker.fetch("/greet-later?name=Ada");
	const { id } = await response.json<{ id: string }>();

	const [instance] = await introspector.get();
	await instance.waitForStatus("complete");
	expect(await instance.getOutput()).toEqual({ greeting: "Hola, Ada!" });
	expect(id).toBeTypeOf("string");
});
