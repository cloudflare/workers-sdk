import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { it } from "vitest";

it("runs Worker code when Containers are disabled", async ({ expect }) => {
	const response = await exports.default.fetch("http://example.com/");
	expect(await response.text()).toBe("Worker is ready");
});

it("runs Durable Objects without their Containers", async ({ expect }) => {
	for (const namespace of [env.NAMED_CONTAINER, env.DEFAULT_CONTAINER]) {
		await runInDurableObject(
			namespace.getByName("disabled-test"),
			(_, state) => {
				expect(state.container).toBeUndefined();
			}
		);
	}
});
