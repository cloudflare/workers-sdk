import { Sidebar, Tooltip, useSidebar } from "@cloudflare/kumo";
import * as React from "react";
import { SidebarGroupPopup } from "./SidebarGroupPopup";
import { SidebarLinkSubButton } from "./SidebarLink";
import type { SidebarNavGroupConfig } from "./sidebar-groups";
import type { SidebarGroupId } from "./sidebar-state";

interface SidebarNavGroupProps {
	group: SidebarNavGroupConfig;
	isOpen: boolean;
	onOpenChange: (groupId: SidebarGroupId, open: boolean) => void;
}

export function SidebarNavGroup({
	group,
	isOpen,
	onOpenChange,
}: SidebarNavGroupProps): React.JSX.Element {
	const sidebar = useSidebar();
	const [tooltipOpen, setTooltipOpen] = React.useState(false);

	const IconComponent = group.icon;
	const hasActiveItem = group.items.some((item) => item.isActive);
	const expanded = hasActiveItem || isOpen;

	const iconElement = (
		<IconComponent className="h-4 w-4 shrink-0 fill-current text-kumo-subtle" />
	);

	return (
		<Sidebar.MenuItem>
			<Sidebar.Collapsible
				onOpenChange={(open) => {
					if (sidebar.open) {
						onOpenChange(group.groupId, open);
					}
				}}
				open={sidebar.open && expanded}
			>
				<div className="w-full *:w-full">
					<Tooltip
						content={group.title}
						onOpenChange={setTooltipOpen}
						open={!sidebar.open && tooltipOpen}
						side="right"
					>
						<SidebarGroupPopup
							disabled={sidebar.open}
							emptyLabel={group.emptyLabel}
							items={group.items}
							title={group.title}
						>
							<Sidebar.MenuButton
								active={!sidebar.open && hasActiveItem}
								data-panel-open={sidebar.open && expanded ? "" : undefined}
								icon={iconElement}
								onClick={() => {
									setTooltipOpen(false);
									if (sidebar.open) {
										onOpenChange(group.groupId, !expanded);
									}
								}}
							>
								{group.title} <Sidebar.MenuChevron />
							</Sidebar.MenuButton>
						</SidebarGroupPopup>
					</Tooltip>
				</div>
				<Sidebar.CollapsibleContent>
					<Sidebar.MenuSub>
						{group.items.length === 0 ? (
							<div className="flex h-8 items-center px-5 text-kumo-subtle">
								{group.emptyLabel}
							</div>
						) : (
							group.items.map((item) => (
								<SidebarLinkSubButton
									active={item.isActive}
									className="cursor-pointer"
									key={item.id}
									link={item.link}
								>
									{item.label}
								</SidebarLinkSubButton>
							))
						)}
					</Sidebar.MenuSub>
				</Sidebar.CollapsibleContent>
			</Sidebar.Collapsible>
		</Sidebar.MenuItem>
	);
}
