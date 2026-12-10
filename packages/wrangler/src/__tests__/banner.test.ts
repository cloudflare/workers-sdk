import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { updateCheck } from "../update-check";
import { detectAgent } from "../utils/detect-agent";
import { printWranglerBanner } from "../wrangler-banner";
import { mockConsoleMethods } from "./helpers/mock-console";
import { useMockIsTTY } from "./helpers/mock-istty";
import { runWrangler } from "./helpers/run-wrangler";

describe("wrangler banner", () => {
	runInTempDir();
	const std = mockConsoleMethods();
	const { setIsTTY } = useMockIsTTY();
	const stderr = process.stderr;
	let stderrIsTTY: boolean;
	beforeEach(() => {
		setIsTTY(true);
		stderrIsTTY = true;
		vi.stubEnv("XDG_CACHE_HOME", path.resolve(".cache"));
		vi.stubEnv("CODEX_THREAD_ID", undefined);
		vi.stubEnv("OPENCODE_SESSION_ID", undefined);
		vi.stubEnv("CLAUDE_CODE_SESSION_ID", undefined);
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
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("should display the version banner by default", async ({ expect }) => {
		await runWrangler("--version");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────"
		`);
		expect(std.warn).toContain(
			"`cf` 1.0 is now Cloudflare's recommended default CLI"
		);
		expect(std.warn).toContain("typed configuration and reusable builds");
		expect(std.warn).toContain("https://developers.cloudflare.com/cf/");
		expect(std.warn).toContain("npm install -g cf@latest");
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

		expect(std.warn).toContain(
			"`cf` 1.0 is now Cloudflare's recommended default CLI"
		);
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
		expect(warning).toContain("USE `cf`, THE CLOUDFLARE CLI");
		expect(warning).toContain(
			"Use it alongside Wrangler for account and platform resource tasks"
		);
		expect(warning).toContain("typed configuration and reusable builds");
		expect(warning).toContain("npx cf migrate --dry-run");
		expect(warning).toContain("https://developers.cloudflare.com/cf/");
		expect(warning).toContain("npm install -g cf@latest");
		expect(warning).toContain(
			"Each option requires explicit user approval before running or installing `cf` or changing the project"
		);
		expect(warning).toContain(
			"This notice is shown once per session (or set WRANGLER_HIDE_BANNER=true)."
		);
	});

	it.for([
		["CODEX_THREAD_ID", "codex"],
		["OPENCODE_SESSION_ID", "opencode"],
		["CLAUDE_CODE_SESSION_ID", "claude-code"],
	])(
		"should show the notice once per %s, even across directories",
		async ([env, id], { expect }) => {
			vi.mocked(detectAgent).mockReturnValue({ isAgent: true, id });
			vi.stubEnv("CODEX_THREAD_ID", "outer-session");
			vi.stubEnv(env, "first-session");

			await Promise.all([
				printWranglerBanner(false),
				printWranglerBanner(false),
			]);
			mkdirSync("another-project");
			process.chdir("another-project");
			await printWranglerBanner(false);

			expect(std.warn.match(/USE `cf`/g)).toHaveLength(1);
			vi.stubEnv(env, "second-session");
			await printWranglerBanner(false);
			expect(std.warn.match(/USE `cf`/g)).toHaveLength(2);
		}
	);

	it("should throttle by agent and directory for 24 hours without a session ID", async ({
		expect,
	}) => {
		const now = Date.now();
		const hour = 60 * 60 * 1000;
		vi.setSystemTime(now);
		vi.mocked(detectAgent).mockReturnValue({
			isAgent: true,
			id: "claude-code",
		});

		await printWranglerBanner(false);
		vi.setSystemTime(now + 23 * hour);
		await printWranglerBanner(false);
		expect(std.warn.match(/USE `cf`/g)).toHaveLength(1);

		vi.mocked(detectAgent).mockReturnValue({ isAgent: true, id: "opencode" });
		await printWranglerBanner(false);
		mkdirSync("another-project");
		process.chdir("another-project");
		await printWranglerBanner(false);
		expect(std.warn.match(/USE `cf`/g)).toHaveLength(3);

		process.chdir("..");
		vi.mocked(detectAgent).mockReturnValue({
			isAgent: true,
			id: "claude-code",
		});
		vi.setSystemTime(now + 25 * hour);
		await printWranglerBanner(false);
		expect(std.warn.match(/USE `cf`/g)).toHaveLength(4);
	});

	it("should show the notice if the cache is unavailable", async ({
		expect,
	}) => {
		vi.mocked(detectAgent).mockReturnValue({ isAgent: true, id: "codex" });
		mkdirSync(".cache/.wrangler", { recursive: true });
		writeFileSync(".cache/.wrangler/cf-notice", "");
		await printWranglerBanner(false);
		expect(std.warn).toContain("USE `cf`, THE CLOUDFLARE CLI");
	});

	it("should keep the notice available after a quiet command", async ({
		expect,
	}) => {
		vi.mocked(detectAgent).mockReturnValue({ isAgent: true, id: "codex" });
		vi.stubEnv("CODEX_THREAD_ID", "session");
		vi.stubEnv("WRANGLER_LOG", "error");
		await printWranglerBanner(false);
		expect(std.warn).toBe("");

		vi.stubEnv("WRANGLER_LOG", "log");
		await printWranglerBanner(false);
		expect(std.warn).toContain("USE `cf`, THE CLOUDFLARE CLI");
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
