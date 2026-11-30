import {
	createFileRoute,
	getRouteApi,
	Outlet,
	useNavigate,
	useRouterState,
} from "@tanstack/react-router";
import { useEffect, type JSX } from "react";
import { getSelectedWorker } from "../utils/workers";
import { isEmailCaptureId } from "./email/shared/types";

export const Route = createFileRoute("/email")({
	component: EmailLayout,
	validateSearch: (
		search: Record<string, unknown>
	): { lookup?: "message-id"; worker?: string } => ({
		lookup: search.lookup === "message-id" ? "message-id" : undefined,
		worker: typeof search.worker === "string" ? search.worker : undefined,
	}),
});

const rootRoute = getRouteApi("__root__");

function EmailLayout(): JSX.Element {
	const { workers } = rootRoute.useLoaderData();
	const search = Route.useSearch();
	const navigate = useNavigate();
	const { isLoading, pathname } = useRouterState({
		select: (s) => ({
			isLoading: s.isLoading,
			pathname: s.location.pathname,
		}),
	});

	const routingDetailMatch = /^\/email\/routing\/([^/]+)$/.exec(pathname);
	const captureId = routingDetailMatch?.[1];
	const listRoute =
		pathname === "/email/routing"
			? ("/email/routing" as const)
			: pathname === "/email/sending"
				? ("/email/sending" as const)
				: undefined;

	const selectedWorker =
		getSelectedWorker(
			workers,
			search.worker === undefined
				? ""
				: `?worker=${encodeURIComponent(search.worker)}`
		)?.name ?? "";

	useEffect(() => {
		if (isLoading) {
			return;
		}
		// Detail URLs identify a specific Worker-owned resource. If that Worker is
		// no longer visible, preserve the requested identity so the detail API can
		// report it as missing or unavailable instead of targeting the default Worker.
		if (captureId !== undefined) {
			if (
				search.lookup === "message-id" ||
				!isEmailCaptureId(captureId) ||
				search.worker !== undefined ||
				selectedWorker === ""
			) {
				return;
			}
			void navigate({
				params: { captureId },
				replace: true,
				search: (previous) => ({ ...previous, worker: selectedWorker }),
				to: "/email/routing/$captureId",
			});
			return;
		}
		if (selectedWorker === "" || search.worker === selectedWorker) {
			return;
		}

		if (listRoute) {
			void navigate({
				replace: true,
				search: (previous) => ({ ...previous, worker: selectedWorker }),
				to: listRoute,
			});
		}
	}, [
		captureId,
		listRoute,
		isLoading,
		navigate,
		search.lookup,
		search.worker,
		selectedWorker,
	]);

	return <Outlet />;
}
