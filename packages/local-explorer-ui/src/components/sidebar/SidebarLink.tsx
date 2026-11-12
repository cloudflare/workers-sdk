import { Sidebar } from "@cloudflare/kumo";
import { useLinkProps, type UseLinkPropsOptions } from "@tanstack/react-router";
import type { SidebarNavItem } from "./sidebar-groups";
import type { ComponentProps, JSX } from "react";

type SidebarMenuButtonProps = ComponentProps<typeof Sidebar.MenuButton>;
type SidebarMenuSubButtonProps = ComponentProps<typeof Sidebar.MenuSubButton>;

export function SidebarLinkButton({
	children,
	link,
	...props
}: Omit<SidebarMenuButtonProps, "href"> & {
	link: SidebarNavItem["link"];
}): JSX.Element {
	const { children: _children, ...linkProps } = useLinkProps(
		link as UseLinkPropsOptions
	);
	return (
		<Sidebar.MenuButton
			{...props}
			{...(linkProps as Omit<SidebarMenuButtonProps, "children">)}
		>
			{children}
		</Sidebar.MenuButton>
	);
}

export function SidebarLinkSubButton({
	children,
	link,
	...props
}: Omit<SidebarMenuSubButtonProps, "href"> & {
	link: SidebarNavItem["link"];
}): JSX.Element {
	const { children: _children, ...linkProps } = useLinkProps(
		link as UseLinkPropsOptions
	);

	return (
		<Sidebar.MenuSubButton
			{...props}
			{...(linkProps as Omit<SidebarMenuSubButtonProps, "children">)}
		>
			{children}
		</Sidebar.MenuSubButton>
	);
}
