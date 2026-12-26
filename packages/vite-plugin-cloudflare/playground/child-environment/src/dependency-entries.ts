export async function getDependencyEntries() {
	const [
		{ marker: mainEntry, adapter },
		{ marker: moduleEntry, checkType, runtime },
	] = await Promise.all([
		import("@playground/optimizer-main/lib/agent.cjs"),
		import("@playground/optimizer-module/lib/read-entry.js"),
	]);
	return { mainEntry, adapter, moduleEntry, checkType, runtime };
}
