import { spawnSync } from "node:child_process";
import fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, it, vi } from "vitest";
import { runInTempDir } from "../src/test-helpers";
import {
	getWranglerHiddenDirPath,
	getWranglerTmpDir,
	sweepStaleWranglerTmpDirs,
} from "../src/wrangler-tmp-dir";

describe("getWranglerHiddenDirPath()", () => {
	it("should return .wrangler path in project root", ({ expect }) => {
		expect(getWranglerHiddenDirPath("/project")).toBe(
			path.join("/project", ".wrangler")
		);
	});

	it("should use current working directory when projectRoot is undefined", ({
		expect,
	}) => {
		expect(getWranglerHiddenDirPath(undefined)).toBe(
			path.join(process.cwd(), ".wrangler")
		);
	});
});

describe("getWranglerTmpDir() owner heartbeat", () => {
	runInTempDir();

	afterEach(() => {
		vi.useRealTimers();
	});

	it("refreshes the owner file while the directory is in use, and stops after remove()", ({
		expect,
	}) => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
		const tmp = getWranglerTmpDir(process.cwd(), "dev");
		const ownerFile = `${tmp.path}.pid`;
		// Age the owner file so a refresh is observable.
		const twoDaysAgo = (Date.now() - 2 * 24 * 60 * 60 * 1000) / 1000;
		fs.utimesSync(ownerFile, twoDaysAgo, twoDaysAgo);
		const agedMs = fs.statSync(ownerFile).mtimeMs;

		vi.advanceTimersByTime(60 * 60 * 1000);
		expect(fs.statSync(ownerFile).mtimeMs).toBeGreaterThan(agedMs);

		tmp.remove();
		expect(fs.existsSync(tmp.path)).toBe(false);
		expect(fs.existsSync(ownerFile)).toBe(false);
		// A stopped heartbeat must not recreate the owner file.
		vi.advanceTimersByTime(60 * 60 * 1000);
		expect(fs.existsSync(ownerFile)).toBe(false);
	});
});

describe("sweepStaleWranglerTmpDirs()", () => {
	runInTempDir();

	const ageDir = (dir: string, ageMs: number): void => {
		const seconds = (Date.now() - ageMs) / 1000;
		fs.utimesSync(dir, seconds, seconds);
	};

	it("removes orphaned dirs older than the staleness threshold", ({
		expect,
	}) => {
		const tmpRoot = path.join(process.cwd(), ".wrangler", "tmp");
		fs.mkdirSync(tmpRoot, { recursive: true });
		const stale = path.join(tmpRoot, "bundle-stale");
		const fresh = path.join(tmpRoot, "bundle-fresh");
		fs.mkdirSync(stale);
		fs.mkdirSync(fresh);
		ageDir(stale, 2 * 24 * 60 * 60 * 1000);

		sweepStaleWranglerTmpDirs(tmpRoot);

		expect(fs.existsSync(stale)).toBe(false);
		expect(fs.existsSync(fresh)).toBe(true);
	});

	it("keeps stale-looking dirs owned by a live process", ({ expect }) => {
		// A long-running `wrangler dev` keeps its bundle directory for the whole
		// session, and that directory's mtime stops changing once it goes idle.
		// Another wrangler command must not sweep it just because it looks old.
		const tmpRoot = path.join(process.cwd(), ".wrangler", "tmp");
		fs.mkdirSync(tmpRoot, { recursive: true });
		const live = path.join(tmpRoot, "dev-abc123");
		fs.mkdirSync(live);
		fs.writeFileSync(`${live}.pid`, String(process.pid));
		ageDir(live, 2 * 24 * 60 * 60 * 1000);

		sweepStaleWranglerTmpDirs(tmpRoot);

		expect(fs.existsSync(live)).toBe(true);
		expect(fs.existsSync(`${live}.pid`)).toBe(true);
	});

	it("removes stale dirs whose owner PID was reused by another process", ({
		expect,
	}) => {
		// The owner crashed long ago and its PID now belongs to a live process
		// (simulated here by this test process). Its heartbeat stopped, so the
		// directory must be treated as orphaned.
		const tmpRoot = path.join(process.cwd(), ".wrangler", "tmp");
		fs.mkdirSync(tmpRoot, { recursive: true });
		const reused = path.join(tmpRoot, "dev-abc123");
		fs.mkdirSync(reused);
		fs.writeFileSync(`${reused}.pid`, String(process.pid));
		ageDir(`${reused}.pid`, 2 * 24 * 60 * 60 * 1000);
		ageDir(reused, 2 * 24 * 60 * 60 * 1000);

		sweepStaleWranglerTmpDirs(tmpRoot);

		expect(fs.existsSync(reused)).toBe(false);
		expect(fs.existsSync(`${reused}.pid`)).toBe(false);
	});

	it("removes stale dirs whose owning process has exited", ({ expect }) => {
		const tmpRoot = path.join(process.cwd(), ".wrangler", "tmp");
		fs.mkdirSync(tmpRoot, { recursive: true });
		// `spawnSync` returns only after the child has exited, so its PID now
		// belongs to a process that no longer exists and `process.kill` reports ESRCH.
		const { pid } = spawnSync(process.execPath, ["-e", ""]);
		const dead = path.join(tmpRoot, "dev-abc123");
		fs.mkdirSync(dead);
		fs.writeFileSync(`${dead}.pid`, String(pid));
		ageDir(dead, 2 * 24 * 60 * 60 * 1000);

		sweepStaleWranglerTmpDirs(tmpRoot);

		expect(fs.existsSync(dead)).toBe(false);
		expect(fs.existsSync(`${dead}.pid`)).toBe(false);
	});

	it("removes owner files whose directory no longer exists", ({ expect }) => {
		const tmpRoot = path.join(process.cwd(), ".wrangler", "tmp");
		fs.mkdirSync(tmpRoot, { recursive: true });
		const orphan = path.join(tmpRoot, "dev-gone.pid");
		fs.writeFileSync(orphan, String(process.pid));

		sweepStaleWranglerTmpDirs(tmpRoot);

		expect(fs.existsSync(orphan)).toBe(false);
	});

	it("does not throw when the tmp root is missing", ({ expect }) => {
		const tmpRoot = path.join(process.cwd(), ".wrangler", "tmp");
		expect(() => sweepStaleWranglerTmpDirs(tmpRoot)).not.toThrow();
	});

	it("only sweeps a given root once per process", ({ expect }) => {
		const tmpRoot = path.join(process.cwd(), ".wrangler", "tmp");
		fs.mkdirSync(tmpRoot, { recursive: true });
		const orphan = path.join(tmpRoot, "bundle-orphan");
		fs.mkdirSync(orphan);
		ageDir(orphan, 2 * 24 * 60 * 60 * 1000);

		sweepStaleWranglerTmpDirs(tmpRoot);
		expect(fs.existsSync(orphan)).toBe(false);

		// Recreate an equally stale entry; the cached root must skip rescanning.
		fs.mkdirSync(orphan);
		ageDir(orphan, 2 * 24 * 60 * 60 * 1000);
		sweepStaleWranglerTmpDirs(tmpRoot);
		expect(fs.existsSync(orphan)).toBe(true);
	});
});
