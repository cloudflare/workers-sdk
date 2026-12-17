import fs from "node:fs";
import path from "node:path";
import { describe, it } from "vitest";

type WranglerSchema = {
	$ref?: string;
	allOf?: { $ref: string }[];
	allowTrailingCommas?: boolean;
	definitions?: {
		RawConfig?: {
			properties?: { workers_dev?: { anyOf?: Record<string, unknown>[] } };
		};
		WorkersDevSettings?: {
			properties?: Record<string, { type?: string }>;
			additionalProperties?: boolean;
		};
		DurableObjectMigration?: { properties?: Record<string, unknown> };
		RawDurableObjectsConfig?: {
			properties?: Record<string, unknown>;
			required?: string[];
		};
		DurableObjectCodeUpdateStrategy?: {
			properties?: {
				mode?: { enum?: string[] };
				max_delay?: {
					type?: string;
					minimum?: number;
					maximum?: number;
					multipleOf?: number;
					default?: number;
				};
			};
			required?: string[];
		};
		ContainerApp?: {
			properties?: {
				images?: {
					additionalProperties?: { $ref?: string };
				};
				scheduling_policy?: {
					enum?: string[];
				};
			};
		};
		DurableObjectContainerImage?: {
			anyOf?: {
				properties?: Record<string, unknown>;
				required?: string[];
			}[];
		};
		FederatedCredential?: {
			anyOf?: unknown[];
			properties?: { provider?: { enum?: string[] } };
			allOf?: {
				if?: { properties?: { provider?: { const?: string } } };
				then?: { $ref?: string };
			}[];
		};
		GcpFederatedCredential?: {
			properties?: Record<string, unknown>;
		};
	};
};

function readSchema(): WranglerSchema {
	const schemaFile = path.join(__dirname, "../../config-schema.json");
	return JSON.parse(fs.readFileSync(schemaFile, "utf-8")) as WranglerSchema;
}

describe("config schema", () => {
	it("keeps allowTrailingCommas off the root $ref", ({ expect }) => {
		const schema = readSchema();

		// `allowTrailingCommas` is a VS Code extension to JSON Schema. In draft-07 a
		// `$ref` overrides its sibling keywords, so an editor resolving a root `$ref`
		// discards anything next to it — which would make every trailing comma in a
		// `wrangler.jsonc` report a spurious `jsonc(519)` warning. Keeping the
		// reference inside `allOf` leaves `allowTrailingCommas` on the root.
		expect(schema.allowTrailingCommas).toBe(true);
		expect(schema).not.toHaveProperty("$ref");
		expect(schema.allOf).toEqual([{ $ref: "#/definitions/RawConfig" }]);
	});

	it("describes every migration operation wrangler accepts", ({ expect }) => {
		const schema = readSchema();
		const migration = schema.definitions?.DurableObjectMigration;

		// The schema is generated from `DurableObjectMigration`, so anything missing
		// from that type is reported by editors as an unknown key, even though
		// `normalizeAndValidateConfig` accepts it and the deploy succeeds. All four
		// operations below are documented on the legacy class-migrations page.
		expect(Object.keys(migration?.properties ?? {})).toEqual(
			expect.arrayContaining([
				"new_classes",
				"new_sqlite_classes",
				"renamed_classes",
				"transferred_classes",
				"deleted_classes",
			])
		);
	});

	it("includes Durable Object code update strategy configuration", ({
		expect,
	}) => {
		const schema = readSchema();
		const durableObjects = schema.definitions?.RawDurableObjectsConfig;
		const strategy = schema.definitions?.DurableObjectCodeUpdateStrategy;

		expect(durableObjects?.properties).toHaveProperty("bindings");
		expect(durableObjects?.properties).toHaveProperty("code_update_strategy");
		expect(durableObjects?.required ?? []).not.toContain("bindings");
		expect(strategy?.properties?.mode?.enum).toEqual(["immediate", "deferred"]);
		expect(strategy?.properties?.max_delay?.type).toBe("number");
		expect(strategy?.properties?.max_delay?.minimum).toBe(0);
		expect(strategy?.properties?.max_delay?.maximum).toBe(86400);
		expect(strategy?.properties?.max_delay?.multipleOf).toBe(0.001);
		expect(strategy?.properties?.max_delay?.default).toBe(300);
		expect(strategy?.required).toContain("mode");
	});

	it("accepts workers_dev as a boolean or an object of parts", ({ expect }) => {
		const schema = readSchema();

		expect(
			schema.definitions?.RawConfig?.properties?.workers_dev?.anyOf
		).toEqual([
			{ type: "boolean" },
			{ $ref: "#/definitions/WorkersDevSettings" },
		]);
		const settings = schema.definitions?.WorkersDevSettings;
		expect(settings?.properties?.http?.type).toBe("boolean");
		expect(settings?.properties?.email?.type).toBe("boolean");
		expect(settings?.additionalProperties).toBe(false);
	});

	it("includes Durable Object-managed container configuration", ({
		expect,
	}) => {
		const schema = readSchema();
		const container = schema.definitions?.ContainerApp;
		const image = schema.definitions?.DurableObjectContainerImage;

		expect(container?.properties?.scheduling_policy?.enum).toContain(
			"durable_object"
		);
		expect(container?.properties?.images?.additionalProperties?.$ref).toBe(
			"#/definitions/DurableObjectContainerImage"
		);
		expect(image?.anyOf?.map((variant) => variant.required)).toEqual([
			["dockerfile"],
			["image"],
		]);
		const dockerfile = image?.anyOf?.find((variant) =>
			variant.required?.includes("dockerfile")
		);
		const registry = image?.anyOf?.find((variant) =>
			variant.required?.includes("image")
		);
		expect(dockerfile?.properties?.build_context).toMatchObject({
			type: "string",
		});
		expect(dockerfile?.properties?.build_vars).toMatchObject({
			type: "object",
			additionalProperties: { type: "string" },
		});
		expect(registry?.properties).not.toHaveProperty("build_context");
		expect(registry?.properties).not.toHaveProperty("build_vars");
	});

	it("offers only the chosen provider's fields for federated credentials", ({
		expect,
	}) => {
		const credential = readSchema().definitions?.FederatedCredential;

		// With `anyOf`, editors would offer every provider's fields at once.
		expect(credential?.anyOf).toBeUndefined();
		expect(credential?.properties?.provider?.enum).toEqual([
			"aws",
			"gcp",
			"anthropic",
			"openai",
		]);
		expect(
			credential?.allOf?.map((branch) => [
				branch.if?.properties?.provider?.const,
				branch.then?.$ref,
			])
		).toEqual([
			["aws", "#/definitions/AwsFederatedCredential"],
			["gcp", "#/definitions/GcpFederatedCredential"],
			["anthropic", "#/definitions/AnthropicFederatedCredential"],
			["openai", "#/definitions/OpenAiFederatedCredential"],
		]);
		expect(
			readSchema().definitions?.GcpFederatedCredential?.properties
		).toHaveProperty("target_url.type", "string");
	});
});
