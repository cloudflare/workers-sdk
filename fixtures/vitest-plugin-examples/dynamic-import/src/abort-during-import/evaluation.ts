// Names of the modules in this directory whose evaluation has started. Lets a
// test abort a Durable Object at a known point: while a module it is importing
// is still evaluating (during its top-level `await`).
const started = new Set<string>();

export function markEvaluationStarted(name: string): void {
	started.add(name);
}

export async function waitForEvaluationToStart(name: string): Promise<void> {
	while (!started.has(name)) {
		await scheduler.wait(10);
	}
}
