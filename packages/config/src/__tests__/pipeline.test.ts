import { describe, it } from "vitest";
import { bindings } from "../bindings";
import { BindingSchema } from "../schema";

const streamId = "0123456789abcdef0123456789abcdef";

describe("Pipelines bindings", () => {
	it("accepts a stream ID", ({ expect }) => {
		const binding = bindings.pipeline({ streamId });
		expect(BindingSchema.parse(binding)).toEqual(binding);
	});

	it.for([undefined, null, 42, {}])(
		"requires a string stream ID: %j",
		(value, { expect }) => {
			expect(
				BindingSchema.safeParse({ type: "pipeline", streamId: value }).success
			).toBe(false);
		}
	);
});
