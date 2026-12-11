import assert from "node:assert/strict";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { removeDir } from "@cloudflare/workers-utils/fs-helpers";
import { it } from "vitest";
import { embedWorkersPlugin } from "./embed-workers";

it("registers Worker templates and their transitive imports for watch", async ({
	expect,
	onTestFinished,
}) => {
	const templateRoot = await mkdtemp(
		path.join(await realpath(tmpdir()), "remote-worker-")
	);
	onTestFinished(() => removeDir(templateRoot));
	const entry = path.join(templateRoot, "example.ts");
	const helper = path.join(templateRoot, "helper.ts");
	const message = path.join(templateRoot, "message.ts");
	await Promise.all([
		writeFile(
			entry,
			'import { message } from "./helper"; export default message;'
		),
		writeFile(helper, 'export { message } from "./message";'),
		writeFile(message, 'export const message = "worker-watch-marker";'),
	]);

	const plugin = embedWorkersPlugin(templateRoot);
	const id = plugin.resolveId("worker:example");
	assert(id);
	const watchFiles = new Set<string>();
	const result = await plugin.load.call(
		{
			addWatchFile(file) {
				watchFiles.add(file);
			},
		},
		id
	);

	expect(result).toContain("worker-watch-marker");
	expect(watchFiles).toEqual(new Set([entry, helper, message]));
});
