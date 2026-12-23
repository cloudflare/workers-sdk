import childProcess from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, test, vi } from "vitest";
import {
	canonicalisePersistRoot,
	withPersistRootStartupLock,
} from "../../src/shared/persist-root-lock";
import { useTmp } from "../test-shared";

const LOCK_CHILD_SCRIPT = String.raw`
	const fs = require("node:fs/promises");
	const path = require("node:path");
	const { withPersistRootStartupLock } = require(process.env.LOCK_MODULE);

	(async () => {
		const root = process.env.LOCK_ROOT;
		const id = process.env.LOCK_CHILD_ID;
		await fs.writeFile(path.join(root, "ready-" + id), "");
		while (true) {
			try {
				await fs.access(path.join(root, "go"));
				break;
			} catch {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
		}
		await withPersistRootStartupLock(root, async () => {
			const eventsPath = path.join(root, "events");
			await fs.appendFile(eventsPath, "start:" + id + "\n");
			await new Promise((resolve) => setTimeout(resolve, 75));
			await fs.appendFile(eventsPath, "end:" + id + "\n");
		});
	})().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
`;

describe("persist root startup lock", () => {
	test("serialises callbacks across processes and removes its lock", async ({
		expect,
	}) => {
		const root = await useTmp();
		const childCount = 5;
		const children = Array.from({ length: childCount }, (_, i) =>
			childProcess.spawn(process.execPath, ["-e", LOCK_CHILD_SCRIPT], {
				stdio: ["ignore", "ignore", "inherit"],
				env: {
					...process.env,
					LOCK_MODULE: path.resolve(
						__dirname,
						"../../src/shared/persist-root-lock.ts"
					),
					LOCK_ROOT: root,
					LOCK_CHILD_ID: String(i),
				},
			})
		);
		const exits = children.map((child) => once(child, "exit"));

		while (
			(await fs.readdir(root)).filter((entry) => entry.startsWith("ready-"))
				.length < childCount
		) {
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		await fs.writeFile(path.join(root, "go"), "");

		for (const [code] of await Promise.all(exits)) {
			expect(code).toBe(0);
		}
		const events = (await fs.readFile(path.join(root, "events"), "utf8"))
			.trim()
			.split("\n");
		expect(events).toHaveLength(childCount * 2);
		for (let i = 0; i < events.length; i += 2) {
			expect(events[i]).toMatch(/^start:/);
			expect(events[i + 1]).toBe(events[i].replace("start:", "end:"));
		}
		await expect(
			fs.stat(path.join(root, ".miniflare-startup.lock"))
		).rejects.toMatchObject({
			code: "ENOENT",
		});
	});

	test("recovers stale locks", async ({ expect }) => {
		const root = await useTmp();
		const lockPath = path.join(root, ".miniflare-startup.lock");
		const stale = new Date(Date.now() - 60_000);
		await fs.writeFile(lockPath, "");
		await fs.utimes(lockPath, stale, stale);

		let called = false;
		await withPersistRootStartupLock(root, async () => {
			called = true;
		});

		expect(called).toBe(true);
		await expect(fs.stat(lockPath)).rejects.toMatchObject({ code: "ENOENT" });
	});

	// Windows reports a lock file another process is deleting as `EPERM`, not
	// `EEXIST`, so a starting instance used to fail instead of waiting its turn.
	test.for(["EPERM", "EACCES", "EBUSY"])(
		"waits its turn when Windows reports %s for a lock being released",
		async (code, { expect, onTestFinished }) => {
			const platform = vi
				.spyOn(process, "platform", "get")
				.mockReturnValue("win32");
			const writeFile = vi.spyOn(fs, "writeFile");
			onTestFinished(() => {
				platform.mockRestore();
				writeFile.mockRestore();
			});
			writeFile.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
			const root = await useTmp();

			let called = false;
			await withPersistRootStartupLock(root, async () => {
				called = true;
			});

			expect(called).toBe(true);
			expect(writeFile).toHaveBeenCalledTimes(2);
		}
	);

	test("waits through a transient Windows error while checking a held lock", async ({
		expect,
		onTestFinished,
	}) => {
		const platform = vi
			.spyOn(process, "platform", "get")
			.mockReturnValue("win32");
		const stat = vi.spyOn(fs, "stat");
		onTestFinished(() => {
			platform.mockRestore();
			stat.mockRestore();
		});
		const root = await useTmp();
		const lockPath = path.join(root, ".miniflare-startup.lock");
		await fs.writeFile(lockPath, "held by another instance");
		// The other instance releases the lock just as we check on it
		stat.mockImplementationOnce(async () => {
			await fs.rm(lockPath, { force: true });
			throw Object.assign(new Error("EPERM"), { code: "EPERM" });
		});

		let called = false;
		await withPersistRootStartupLock(root, async () => {
			called = true;
		});

		expect(called).toBe(true);
		expect(stat).toHaveBeenCalled();
	});

	test("gives up on a Windows permission error that doesn't clear", async ({
		expect,
		onTestFinished,
	}) => {
		const platform = vi
			.spyOn(process, "platform", "get")
			.mockReturnValue("win32");
		const writeFile = vi.spyOn(fs, "writeFile");
		onTestFinished(() => {
			platform.mockRestore();
			writeFile.mockRestore();
		});
		writeFile.mockRejectedValue(
			Object.assign(new Error("denied"), { code: "EACCES" })
		);

		await expect(
			withPersistRootStartupLock(await useTmp(), async () => {})
		).rejects.toMatchObject({ code: "EACCES", message: "denied" });
	});

	test("gives up on a Windows permission error checking a held lock", async ({
		expect,
		onTestFinished,
	}) => {
		const platform = vi
			.spyOn(process, "platform", "get")
			.mockReturnValue("win32");
		const stat = vi.spyOn(fs, "stat");
		onTestFinished(() => {
			platform.mockRestore();
			stat.mockRestore();
		});
		stat.mockRejectedValue(
			Object.assign(new Error("denied"), { code: "EACCES" })
		);
		const root = await useTmp();
		await fs.writeFile(
			path.join(root, ".miniflare-startup.lock"),
			"held by another instance"
		);

		await expect(
			withPersistRootStartupLock(root, async () => {})
		).rejects.toMatchObject({ code: "EACCES", message: "denied" });
	});

	test("still throws other errors acquiring the lock", async ({
		expect,
		onTestFinished,
	}) => {
		const writeFile = vi.spyOn(fs, "writeFile");
		onTestFinished(() => writeFile.mockRestore());
		writeFile.mockRejectedValueOnce(
			Object.assign(new Error("denied"), { code: "EPERM" })
		);
		const platform = vi
			.spyOn(process, "platform", "get")
			.mockReturnValue("linux");
		onTestFinished(() => platform.mockRestore());

		await expect(
			withPersistRootStartupLock(await useTmp(), async () => {})
		).rejects.toMatchObject({ code: "EPERM" });
	});

	test.runIf(process.platform !== "win32")(
		"canonicalises symlink aliases",
		async ({ expect }) => {
			const parent = await useTmp();
			const root = path.join(parent, "root");
			const alias = path.join(parent, "alias");
			await fs.mkdir(root);
			await fs.symlink(root, alias);
			expect(await canonicalisePersistRoot(alias)).toBe(
				await canonicalisePersistRoot(root)
			);
		}
	);
});
