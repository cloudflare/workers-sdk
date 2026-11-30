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
	const { href } = useLinkProps(link as UseLinkPropsOptions);
	return (
		<Sidebar.MenuButton
			{...props} href={href}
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
	const { href } = useLinkProps(link as UseLinkPropsOptions);
	return (
		<Sidebar.MenuSubButton
			{...props} href={href}
		>
			{children}
		</Sidebar.MenuSubButton>
	);
}
