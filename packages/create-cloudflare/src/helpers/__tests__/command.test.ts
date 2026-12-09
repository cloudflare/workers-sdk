import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { readMetricsConfig } from "helpers/metrics-config";
import { describe, test, vi } from "vitest";
import { runWranglerCommand } from "../command";

vi.mock("@cloudflare/cli-shared-helpers/command");
vi.mock("helpers/metrics-config");

describe("runWranglerCommand", () => {
	test("has WRANGLER_SEND_METRICS=false when c3 telemetry is disabled", async ({
		expect,
	}) => {
		vi.mocked(readMetricsConfig).mockReturnValue({
			c3permission: {
				enabled: false,
				date: new Date(2000, 0, 1),
			},
		});
		await runWranglerCommand(["npx", "wrangler", "login"]);

		expect(runCommand).toHaveBeenCalledWith(
			["npx", "wrangler", "login"],
			expect.objectContaining({
				env: expect.objectContaining({
					WRANGLER_SEND_METRICS: "false",
					WRANGLER_HIDE_BANNER: "true",
				}),
			})
		);
	});

	test("doesn't have WRANGLER_SEND_METRICS=false when c3 telemetry is enabled", async ({
		expect,
	}) => {
		vi.mocked(readMetricsConfig).mockReturnValue({
			c3permission: {
				enabled: true,
				date: new Date(2000, 0, 1),
			},
		});
		await runWranglerCommand(["npx", "wrangler", "login"]);

		expect(runCommand).toHaveBeenCalledWith(
			["npx", "wrangler", "login"],
			expect.objectContaining({
				env: expect.objectContaining({
					WRANGLER_HIDE_BANNER: "true",
				}),
			})
		);
		expect(runCommand).toHaveBeenCalledWith(
			["npx", "wrangler", "login"],
			expect.objectContaining({
				env: expect.not.objectContaining({
					WRANGLER_SEND_METRICS: "false",
				}),
			})
		);
	});

	test("always has WRANGLER_HIDE_BANNER=true", async ({ expect }) => {
		vi.mocked(readMetricsConfig).mockReturnValue({});
		await runWranglerCommand(["npx", "wrangler", "whoami"]);

		expect(runCommand).toHaveBeenCalledWith(
			["npx", "wrangler", "whoami"],
			expect.objectContaining({
				env: expect.objectContaining({
					WRANGLER_HIDE_BANNER: "true",
				}),
			})
		);
	});
});
