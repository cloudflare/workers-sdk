import { describe, it } from "vitest";
import {
	renderWorkersDevEmailDefaultWarning,
	validateWorkersDevEmail,
} from "../src/triggers/deploy";

describe("validateWorkersDevEmail", () => {
	it("accepts email with routes when the URL is on", ({ expect }) => {
		expect(() =>
			validateWorkersDevEmail(
				{ url: true, email: true },
				["example.com/*"],
				"workers_dev",
				"test"
			)
		).not.toThrow();
	});
});

describe("renderWorkersDevEmailDefaultWarning", () => {
	it("names the consumer's field and config file", ({ expect }) => {
		expect(
			renderWorkersDevEmailDefaultWarning(
				true,
				true,
				"cloudflare.config.ts",
				"workersDev"
			)
		).toMatchInlineSnapshot(`
			"Because 'workersDev.email' is not in your cloudflare.config.ts, the workers.dev email address of this Worker will be reset to its default (off during the beta) for this deployment. It was turned on, for example in the dashboard.
			To keep it on, set 'workersDev.email' to true in your cloudflare.config.ts."
		`);
	});
});
