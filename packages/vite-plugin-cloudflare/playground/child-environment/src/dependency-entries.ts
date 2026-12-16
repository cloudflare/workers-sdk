export async function getDependencyEntries() {
	const [{ marker: mainEntry }, { marker: moduleEntry, checkType, runtime }] =
		await Promise.all([
			import("@playground/optimizer-main/lib/agent.cjs"),
			import("@playground/optimizer-module/lib/read-entry.js"),
		]);
	return { mainEntry, moduleEntry, checkType, runtime };
}
