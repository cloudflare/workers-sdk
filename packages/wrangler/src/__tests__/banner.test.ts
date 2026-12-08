import { beforeEach, describe, it, vi } from "vitest";
import { detectAgent } from "../utils/detect-agent";
import { printWranglerBanner } from "../wrangler-banner";
import { mockConsoleMethods } from "./helpers/mock-console";
import { useMockIsTTY } from "./helpers/mock-istty";
import { runWrangler } from "./helpers/run-wrangler";

vi.unmock("../cf-migration-notice");

describe("wrangler banner", () => {
	const std = mockConsoleMethods();
	const { setIsTTY } = useMockIsTTY();
	beforeEach(() => {
		setIsTTY(true);
		vi.mocked(detectAgent).mockReturnValue({ isAgent: false, id: null });
	});

	it("should display the version banner by default", async ({ expect }) => {
		await runWrangler("--version");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────"
		`);
		expect(std.warn).toContain("Switch to `cf`");
		expect(std.warn).toContain("npm install -g cf");
		expect(std.warn).toContain("npx cf migrate --dry-run");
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
		await printWranglerBanner();

		expect(std.out).toContain("⛅️ wrangler x.x.x");
		expect(std.warn).toBe("");
	});

	it.for([
		{ command: "--version", tty: true, output: "⛅️ wrangler x.x.x" },
		{ command: "--version", tty: false, output: /^x\.x\.x$/ },
		{ command: "--help", tty: false, output: "COMMANDS" },
	])(
		"should show one agent notice for $command with TTY set to $tty",
		async ({ command, tty, output }, { expect }) => {
			setIsTTY(tty);
			vi.mocked(detectAgent).mockReturnValue({ isAgent: true, id: "codex" });
			await runWrangler(command);

			expect(std.out).toMatch(output);
			expect(std.warn).toContain("AI AGENTS — USE `cf`");
			expect(std.warn).toContain("npx cf cli search");
			expect(std.warn).not.toContain("Switch to `cf`");
			expect(std.warn.match(/AI AGENTS/g)).toHaveLength(1);
		}
	);

	it.for(["true", "invalid"])(
		"should skip the agent notice with WRANGLER_HIDE_BANNER=%s",
		async (hideBanner, { expect }) => {
			setIsTTY(false);
			vi.mocked(detectAgent).mockReturnValue({ isAgent: true, id: "codex" });
			vi.stubEnv("WRANGLER_HIDE_BANNER", hideBanner);
			await runWrangler("--version");

			expect(std.out).toBe("x.x.x");
			expect(std.warn).toBe("");
		}
	);
});
