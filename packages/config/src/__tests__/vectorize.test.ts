import { it } from "vitest";
import { bindings } from "../bindings";
import { BindingSchema } from "../schema";

it("uses the same binding config for Vectorize V1 and V2", ({ expect }) => {
	const options = { name: "search", dev: { remote: true } };
	const binding = bindings.vectorizeV2(options);
	expect(binding).toStrictEqual(bindings.vectorize(options));
	expect(BindingSchema.parse(binding)).toStrictEqual(binding);
});
