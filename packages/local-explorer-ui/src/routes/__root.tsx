import { Toasty } from "@cloudflare/kumo";
import {
	createRootRoute,
	Outlet,
	useMatchRoute,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import { useCallback, useMemo } from "react";
import { localExplorerListWorkers } from "../api";
import { NotFound } from "../components/NotFound";
import { AppSidebar, AppSidebarProvider } from "../components/sidebar";
import { KumoLinkProvider } from "../components/KumoLinkProvider"
import { filterVisibleWorkers, getSelectedWorker } from "../utils/workers";

export const Route = createRootRoute({
	component: RootLayout,
	notFoundComponent: NotFound,
	loader: async ({ location }) => {
		try {
			const workersResponse = await localExplorerListWorkers();
			const workers = workersResponse.data?.result ?? [];
			return { bootstrapAuthoritative: true, workers };
		} catch (error) {
			if (/\/cron-triggers(?:\/.*)?$/.test(location.pathname)) {
				return { bootstrapAuthoritative: false, workers: [] };
			}
			throw error;
		}
	},
});

function RootLayout() {
	const loaderData = Route.useLoaderData();
	const routerState = useRouterState();
	const currentPath = routerState.location.pathname;
	const router = useRouter();
	const matchRoute = useMatchRoute();
	const routingDetailParams = matchRoute({
		includeSearch: false,
		to: "/email/routing/$captureId",
	});

	// Filter out internal workers (like __asset-worker__, __router-worker__, etc.)
	const visibleWorkers = useMemo(
		() => filterVisibleWorkers(loaderData.workers),
		[loaderData.workers]
	);

	const selectedWorkerObj = useMemo(
		() => getSelectedWorker(loaderData.workers, routerState.location.searchStr),
		[loaderData.workers, routerState.location.searchStr]
	);

	const selectedWorker = selectedWorkerObj?.name ?? "";

	const handleWorkerChange = useCallback(
		(workerName: string) => {
			if (routingDetailParams) {
				// Email details belong to one worker. Redirect while the selector action
				// is known so browser history changes are not mistaken for worker switches.
				void router.navigate({
					search: (previous) => ({ ...previous, worker: workerName }),
					to: "/email/routing",
				});
				return;
			}

			const currentSearch = new URLSearchParams(routerState.location.searchStr);
			currentSearch.set("worker", workerName);
			router.history.push(
				`${window.location.pathname}?${currentSearch.toString()}`
			);
		},
		[router, routerState.location.searchStr, routingDetailParams]
	);

	return(
		<Toasty>
			<KumoLinkProvider>
				<div className="flex h-screen overflow-hidden">
					<AppSidebarProvider>
						<AppSidebar
						bindings={selectedWorkerObj?.bindings}
						currentPath={currentPath}
						onWorkerChange={handleWorkerChange}
						selectedWorker={selectedWorker}
						workers={visibleWorkers}
						/>
						<main className="flex min-h-0 flex-1 flex-col overflow-y-auto">
							<Outlet />
						</main>
					</AppSidebarProvider>
				</div>
			</KumoLinkProvider>
		</Toasty>
	);
}
