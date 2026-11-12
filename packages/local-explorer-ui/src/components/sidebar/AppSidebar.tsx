import {
	Badge,
	CloudflareLogo,
	Sidebar,
	useSidebar,
	cn,
} from "@cloudflare/kumo";
import { useCallback, useMemo, useState } from "react";
import { LOCAL_EXPLORER_BASE_PATH } from "../../constants";
import { buildSidebarGroups } from "./sidebar-groups";
import { loadGroupState, saveGroupState } from "./sidebar-state";
import { SidebarLinkButton } from "./SidebarLink";
import { SidebarNavGroup } from "./SidebarNavGroup";
import { ThemeToggle } from "./ThemeToggle";
import { WorkerSelector, type LocalExplorerWorker } from "./WorkerSelector";
import type { LocalExplorerWorkerBindings } from "../../api";
import type { SidebarGroupId, SidebarGroupState } from "./sidebar-state";

interface SidebarProps {
	bindings?: LocalExplorerWorkerBindings;
	currentPath: string;
	onWorkerChange: (workerName: string) => void;
	selectedWorker: string;
	workers: LocalExplorerWorker[];
}

export function AppSidebar({
	bindings,
	currentPath,
	onWorkerChange,
	selectedWorker,
	workers,
}: SidebarProps) {
	const sidebar = useSidebar();

	const [groupOpen, setGroupOpen] = useState<SidebarGroupState>(loadGroupState);

	const handleGroupOpenChange = useCallback(
		(groupId: SidebarGroupId, open: boolean) => {
			setGroupOpen((prev) => {
				const next = { ...prev, [groupId]: open };
				saveGroupState(next);
				return next;
			});
		},
		[]
	);

	const showWorkerSelector = workers.length > 1;
	const workerSearch = useMemo(
		() => (showWorkerSelector ? { worker: selectedWorker } : {}),
		[showWorkerSelector, selectedWorker]
	);

	const { primaryGroups, resourceGroups } = useMemo(
		() => buildSidebarGroups({ bindings, currentPath, workerSearch }),
		[bindings, currentPath, workerSearch]
	);

	return (
		<Sidebar>
			<Sidebar.Header className="min-h-14.5 border-b bg-kumo-elevated">
				<div className="flex w-full items-center justify-between">
					<a
						className="box-border flex items-center gap-2.5 px-1"
						href={`${LOCAL_EXPLORER_BASE_PATH}/`}
					>
						<CloudflareLogo
							className={cn(
								"shrink-0 transition-all duration-200",
								sidebar.open ? "h-8 w-8" : "h-6 w-6"
							)}
							variant="glyph"
						/>

						{sidebar.open ? (
							<div className="flex flex-col gap-px">
								<h3 className="text-text text-sm leading-tight font-semibold">
									Local Explorer
								</h3>

								<p className="text-secondary text-[9px] font-medium tracking-wide uppercase">
									Cloudflare DevTools
								</p>
							</div>
						) : null}
					</a>

					{sidebar.open ? (
						<Badge className="mr-1" variant="beta">
							Beta
						</Badge>
					) : null}
				</div>
			</Sidebar.Header>

			<Sidebar.Content className="bg-kumo-elevated">
				<Sidebar.Group className="mt-1">
					{showWorkerSelector && (
						<WorkerSelector
							workers={workers}
							selectedWorker={selectedWorker}
							onWorkerChange={onWorkerChange}
						/>
					)}
				</Sidebar.Group>
				{primaryGroups.map((group) => (
					<Sidebar.Group key={group.groupLabel}>
						<Sidebar.GroupLabel>{group.groupLabel}</Sidebar.GroupLabel>
						<Sidebar.Menu>
							{group.items.map((route) => {
								const RouteIcon = route.icon;
								return (
									<Sidebar.MenuItem key={route.id}>
										<SidebarLinkButton
											active={route.isActive}
											className="cursor-pointer"
											icon={
												<RouteIcon className="h-4 w-4 shrink-0 text-kumo-subtle" />
											}
											link={route.link}
											tooltip={route.label}
										>
											{route.label}
										</SidebarLinkButton>
									</Sidebar.MenuItem>
								);
							})}
						</Sidebar.Menu>
					</Sidebar.Group>
				))}

				<Sidebar.Group>
					<Sidebar.GroupLabel>Bindings</Sidebar.GroupLabel>
					<Sidebar.Menu>
						{resourceGroups.map((group) => (
							<SidebarNavGroup
								group={group}
								isOpen={groupOpen[group.groupId]}
								key={group.groupId}
								onOpenChange={handleGroupOpenChange}
							/>
						))}
					</Sidebar.Menu>
				</Sidebar.Group>
			</Sidebar.Content>

			<Sidebar.Footer className="h-fit border-t border-kumo-fill bg-kumo-elevated py-2">
				<Sidebar.Menu
					className={cn(
						"flex w-full",
						sidebar.open ? "flex-row justify-between" : "flex-col-reverse"
					)}
				>
					<Sidebar.MenuItem>
						<Sidebar.Trigger className="shrink-0 cursor-pointer hover:bg-kumo-tint" />
					</Sidebar.MenuItem>
					<Sidebar.MenuItem>
						<ThemeToggle />
					</Sidebar.MenuItem>
				</Sidebar.Menu>
			</Sidebar.Footer>
		</Sidebar>
	);
}
