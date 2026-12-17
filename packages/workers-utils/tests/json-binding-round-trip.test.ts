import { describe, it } from "vitest";
import { convertConfigToBindings } from "../src/binding-utils";
import { mapWorkerMetadataBindings } from "../src/map-worker-metadata-bindings";
import type { WorkerMetadataBinding } from "../src/types";

/**
 * Regression tests for https://github.com/cloudflare/workers-sdk/issues/17728
 *
 * A deployed Worker's bindings are downloaded (e.g. `wrangler init --from-dash`) into
 * Wrangler config, and then converted back into bindings when the config is uploaded.
 * The binding type declared on the deployed Worker must survive that round trip.
 */
describe("downloaded metadata bindings round trip through config", () => {
	function roundTrip(bindings: WorkerMetadataBinding[]) {
		const config = mapWorkerMetadataBindings(bindings);
		// `RawConfig` is what gets written out and read back in as the user's config
		return convertConfigToBindings(
			JSON.parse(JSON.stringify(config)) as Parameters<
				typeof convertConfigToBindings
			>[0]
		);
	}

	it("keeps a json binding holding a string as a json binding", ({
		expect,
	}) => {
		const result = roundTrip([
			{ type: "json", name: "OPTIONS", json: "hello" },
		]);
		expect(result.OPTIONS).toEqual({ type: "json", value: "hello" });
	});

	it("keeps a plain_text binding as plain_text", ({ expect }) => {
		const result = roundTrip([
			{ type: "plain_text", name: "OPTIONS", text: "hello" },
		]);
		expect(result.OPTIONS).toEqual({ type: "plain_text", value: "hello" });
	});

	it("keeps a json binding holding an object as a json binding", ({
		expect,
	}) => {
		const result = roundTrip([
			{ type: "json", name: "OPTIONS", json: { key: "value" } },
		]);
		expect(result.OPTIONS).toEqual({ type: "json", value: { key: "value" } });
	});
});
