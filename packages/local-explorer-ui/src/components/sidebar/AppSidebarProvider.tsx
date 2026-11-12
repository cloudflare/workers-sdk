import { Sidebar } from "@cloudflare/kumo";
import * as React from "react";
import { saveSidebarOpenState, loadSidebarOpenState } from "./sidebar-state";

interface AppSidebarProviderProps {
	children: React.ComponentProps<typeof Sidebar.Provider>["children"];
}

export function AppSidebarProvider({ children }: AppSidebarProviderProps) {
	const [open, setOpen] = React.useState<boolean>(loadSidebarOpenState);

	const handleOpenChange = React.useCallback((nextOpen: boolean) => {
		setOpen(nextOpen);
		saveSidebarOpenState(nextOpen);
	}, []);

	return (
		<Sidebar.Provider
			onOpenChange={handleOpenChange}
			open={open}
			resizable={true}
		>
			{children}
		</Sidebar.Provider>
	);
}
