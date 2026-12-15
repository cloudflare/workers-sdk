export async function getDependencyEntries() {
	const [{ marker: mainEntry }, { marker: moduleEntry }] = await Promise.all([
		import("@playground/optimizer-main/lib/agent.cjs"),
		import("@playground/optimizer-module/lib/read-entry.js"),
	]);
	return { mainEntry, moduleEntry };
}
