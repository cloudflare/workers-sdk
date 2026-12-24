import { describe, test } from "vitest";
import { convertConfigToBindings, getBindings } from "../src/binding-utils";
import type { Config } from "../src/config/config";

const d1_databases = [
	{
		binding: "DB",
		database_name: "my-db",
		database_id: "production-db-id",
		preview_database_id: "preview-db-id",
	},
];

describe("convertConfigToBindings D1 database ids", () => {
	test.for([{ usePreviewIds: false }, {}])(
		"uses database_id when not using preview ids (%j)",
		(options, { expect }) => {
			const bindings = convertConfigToBindings({ d1_databases }, options);

			expect(bindings.DB).toMatchObject({
				type: "d1",
				database_id: "production-db-id",
			});
		}
	);

	test("uses preview_database_id when using preview ids", ({ expect }) => {
		const bindings = convertConfigToBindings(
			{ d1_databases },
			{ usePreviewIds: true }
		);

		expect(bindings.DB).toMatchObject({
			type: "d1",
			database_id: "preview-db-id",
		});
	});

	test("getBindings uses the production database_id", ({ expect }) => {
		const bindings = getBindings({ d1_databases } as unknown as Config);

		expect(bindings.DB).toMatchObject({
			type: "d1",
			database_id: "production-db-id",
		});
	});
});
