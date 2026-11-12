import type { LocalExplorerWorker } from "../api";

// Internal workers that should be hidden from users
// These are infrastructure workers created by the Vite plugin and other tooling
const INTERNAL_WORKER_NAMES = new Set([
	"__router-worker__",
	"__asset-worker__",
	"__vite_proxy_worker__",
]);

/**
 * Check if a worker name is an internal worker that should be hidden
 */
export function isInternalWorker(workerName: string): boolean {
	return INTERNAL_WORKER_NAMES.has(workerName);
}

/**
 * Filter out internal workers from a list of workers
 */
export function filterVisibleWorkers(
	workers: LocalExplorerWorker[]
): LocalExplorerWorker[] {
	return workers.filter((w) => !isInternalWorker(w.name));
}

/**
 * Get the selected worker based on URL params and available workers
 */
export function getSelectedWorker(
	workers: LocalExplorerWorker[],
	searchStr: string
): LocalExplorerWorker | undefined {
	const visibleWorkers = filterVisibleWorkers(workers);
	const workerFromUrl = new URLSearchParams(searchStr).get("worker");
	const defaultWorker =
		visibleWorkers.find((w) => w.isSelf)?.name ?? visibleWorkers[0]?.name;
	const selectedWorkerName =
		workerFromUrl && visibleWorkers.some((w) => w.name === workerFromUrl)
			? workerFromUrl
			: defaultWorker;
	return visibleWorkers.find((w) => w.name === selectedWorkerName);
}
