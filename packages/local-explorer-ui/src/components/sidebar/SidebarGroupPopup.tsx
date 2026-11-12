import { DropdownMenu } from "@cloudflare/kumo";
import { Link } from "@tanstack/react-router";
import * as React from "react";
import type { SidebarNavItem } from "./sidebar-groups";

interface SidebarGroupPopupProps {
	children: React.ReactElement;
	disabled?: boolean;
	emptyLabel: string;
	items: SidebarNavItem[];
	title: string;
}

export function SidebarGroupPopup({
	children,
	disabled = false,
	emptyLabel,
	items,
	title,
}: SidebarGroupPopupProps): React.JSX.Element {
	const [open, setOpen] = React.useState(false);

	return (
		<DropdownMenu
			onOpenChange={(nextOpen) => {
				if (!disabled) {
					setOpen(nextOpen);
				}
			}}
			open={!disabled && open}
		>
			<DropdownMenu.Trigger render={children} />
			<DropdownMenu.Content
				align="start"
				className="z-100 max-h-72 min-w-48 overflow-y-auto"
				side="right"
				sideOffset={8}
			>
				<DropdownMenu.Group>
					<DropdownMenu.Label className="px-2 py-1.5 text-xs font-medium text-kumo-subtle">
						{title}
					</DropdownMenu.Label>

					{items.length === 0 ? (
						<div className="px-2 py-1.5 text-sm text-kumo-subtle italic">
							{emptyLabel}
						</div>
					) : (
						items.map((item) => (
							<DropdownMenu.Item
								className={
									item.isActive
										? "bg-kumo-elevated font-medium text-kumo-default"
										: undefined
								}
								key={item.id}
								render={
									<Link
										params={item.link.params}
										search={item.link.search}
										to={item.link.to}
									>
										<span className="truncate">{item.label}</span>
									</Link>
								}
							></DropdownMenu.Item>
						))
					)}
				</DropdownMenu.Group>
			</DropdownMenu.Content>
		</DropdownMenu>
	);
}
