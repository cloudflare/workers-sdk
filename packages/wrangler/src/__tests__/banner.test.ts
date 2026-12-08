import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { updateCheck } from "../update-check";
import { detectAgent } from "../utils/detect-agent";
import { printWranglerBanner } from "../wrangler-banner";
import { mockConsoleMethods } from "./helpers/mock-console";
import { useMockIsTTY } from "./helpers/mock-istty";
import { runWrangler } from "./helpers/run-wrangler";

describe("wrangler banner", () => {
	const std = mockConsoleMethods();
	const { setIsTTY } = useMockIsTTY();
	const stderr = process.stderr;
	let stderrIsTTY: boolean;
	beforeEach(() => {
		setIsTTY(true);
		stderrIsTTY = true;
		vi.spyOn(process, "stderr", "get").mockReturnValue(
			new Proxy(stderr, {
				get(stream, property) {
					return property === "isTTY"
						? stderrIsTTY
						: Reflect.get(stream, property);
				},
			})
		);
		vi.mocked(detectAgent).mockReturnValue({ isAgent: false, id: null });
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("should display the version banner by default", async ({ expect }) => {
		await runWrangler("--version");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────"
		`);
		expect(std.warn).toContain("Use `cf`, the new Cloudflare CLI");
		expect(std.warn).toContain("Use one CLI to develop and deploy Workers");
		expect(std.warn).toContain("https://developers.cloudflare.com/cf/");
		expect(std.warn).toContain("npm install -g cf");
		expect(std.warn).toContain("npx cf migrate --dry-run");
	});

	it("should recommend cf when the update check returns a newer major", async ({
		expect,
	}) => {
		vi.mocked(updateCheck).mockResolvedValueOnce({
			status: "update-available",
			latest: "999.0.0",
		});
		await runWrangler("--version");

		expect(std.warn).toContain("Use `cf`, the new Cloudflare CLI");
		expect(std.warn).not.toContain("npm install --save-dev wrangler@");
	});

	it("should hide the version banner when WRANGLER_HIDE_BANNER is present", async ({
		expect,
	}) => {
		vi.stubEnv("WRANGLER_HIDE_BANNER", "true");
		await runWrangler("--version");

		expect(std.out).toMatchInlineSnapshot(`""`);
		expect(std.warn).toBe("");
	});

	it("should not hide the version banner when WRANGLER_HIDE_BANNER=false", async ({
		expect,
	}) => {
		vi.stubEnv("WRANGLER_HIDE_BANNER", "false");
		await runWrangler("--version");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────"
		`);
	});

	it("should keep piped version output quiet for humans", async ({
		expect,
	}) => {
		setIsTTY(false);
		await runWrangler("--version");

		expect(std.out).toBe("x.x.x");
		expect(std.warn).toBe("");
	});

	it("should keep the migration notice out of piped banners", async ({
		expect,
	}) => {
		setIsTTY(false);
		stderrIsTTY = false;
		await printWranglerBanner();

		expect(std.out).toContain("⛅️ wrangler x.x.x");
		expect(std.warn).toBe("");
	});

	it("should show the agent notice even when the banner is piped", async ({
		expect,
	}) => {
		setIsTTY(false);
		stderrIsTTY = false;
		vi.mocked(detectAgent).mockReturnValue({ isAgent: true, id: "codex" });
		await printWranglerBanner();

		const warning = std.warn.replace(/\s+/g, " ");
		expect(std.out).toContain("⛅️ wrangler x.x.x");
		expect(warning).toContain("USE `cf` FOR YOUR NEXT CLOUDFLARE TASK");
		expect(warning).toContain(
			"Use it today for account and resource work such as DNS, D1, and R2, even in a Wrangler project"
		);
		expect(warning).toContain("typed configuration");
		expect(warning).toContain("build once and deploy the same output later");
		expect(warning).toContain("https://developers.cloudflare.com/cf/");
		expect(warning).toContain(
			"Would you like your agent to preview this project's migration (`npx cf migrate --dry-run`), or install `cf` globally to use alongside Wrangler?"
		);
		expect(warning).toContain(
			"Each option requires your explicit consent before your agent runs or installs `cf` or changes the project"
		);
		expect(warning).toContain("offer this choice once and honor your decision");
		expect(warning).not.toContain("Try `npx cf --help`");
	});

	it("should hide the agent notice when WRANGLER_HIDE_BANNER=true", async ({
		expect,
	}) => {
		vi.mocked(detectAgent).mockReturnValue({ isAgent: true, id: "codex" });
		vi.stubEnv("WRANGLER_HIDE_BANNER", "true");
		await runWrangler("--version");

		expect(std.out).toBe("");
		expect(std.warn).toBe("");
	});
});
