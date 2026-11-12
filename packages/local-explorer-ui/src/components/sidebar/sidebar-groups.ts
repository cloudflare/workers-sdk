import {
	ClockCountdownIcon,
	EnvelopeSimpleIcon,
	FlagBannerIcon,
	PulseIcon,
	ListBulletsIcon,
} from "@phosphor-icons/react";
import D1Icon from "../../assets/icons/d1.svg?react";
import DOIcon from "../../assets/icons/durable-objects.svg?react";
import KVIcon from "../../assets/icons/kv.svg?react";
import R2Icon from "../../assets/icons/r2.svg?react";
import WorkflowsIcon from "../../assets/icons/workflows.svg?react";
import type { LocalExplorerWorkerBindings } from "../../api";
import type { FileRouteTypes } from "../../routeTree.gen";
import type { SidebarGroupId } from "./sidebar-state";
import type { FC } from "react";

export interface SidebarNavItem {
	id: string;
	isActive: boolean;
	label: string;
	link: {
		params: object;
		search?: object;
		to: FileRouteTypes["to"];
	};
}
export interface SidebarPrimaryRoute extends SidebarNavItem {
	icon: FC<{ className?: string }>;
}

export interface SidebarPrimaryGroupConfig {
	groupLabel: string;
	items: SidebarPrimaryRoute[];
}

export interface SidebarNavGroupConfig {
	emptyLabel: string;
	groupId: SidebarGroupId;
	icon: FC<{ className?: string }>;
	items: SidebarNavItem[];
	title: string;
}

interface BuildSidebarGroupsOptions {
	bindings?: LocalExplorerWorkerBindings;
	currentPath: string;
	workerSearch: { worker?: string };
}

export function buildSidebarGroups({
	bindings,
	currentPath,
	workerSearch,
}: BuildSidebarGroupsOptions): {
	primaryGroups: SidebarPrimaryGroupConfig[];
	resourceGroups: SidebarNavGroupConfig[];
} {
	const d1Databases = bindings?.d1 ?? [];
	const doNamespaces = (bindings?.do ?? []).filter((ns) => ns.useSqlite);
	const kvNamespaces = bindings?.kv ?? [];
	const r2Buckets = bindings?.r2 ?? [];
	const workflows = bindings?.workflows ?? [];
	const flagshipApps = bindings?.flagship ?? [];

	// Observability is global (not per-binding); expose its views as a group so
	// both pages are discoverable instead of hidden behind an in-header switcher.
	const primaryGroups: SidebarPrimaryGroupConfig[] = [
		{
			groupLabel: "Observability",
			items: [
				{
					icon: PulseIcon,
					id: "traces",
					isActive:
						currentPath === "/observability" ||
						currentPath === "/observability/",
					label: "Traces",
					link: {
						params: {},
						search: workerSearch,
						to: "/observability",
					},
				},
				{
					icon: ListBulletsIcon,
					id: "events",
					isActive: currentPath.startsWith("/observability/events"),
					label: "Events",
					link: {
						params: {},
						search: workerSearch,
						to: "/observability/events",
					},
				},
			],
		},
	];

	const resourceGroups: SidebarNavGroupConfig[] = [
		{
			emptyLabel: "No databases",
			groupId: "d1",
			icon: D1Icon,
			items: d1Databases.map((db) => ({
				id: db.id,
				isActive: currentPath === `/d1/${db.id}`,
				label: db.bindingName,
				link: {
					params: { databaseId: db.id },
					search: { table: undefined, ...workerSearch },
					to: "/d1/$databaseId",
				},
			})),
			title: "D1 Databases",
		},
		{
			emptyLabel: "No SQLite namespaces",
			groupId: "do",
			icon: DOIcon,
			items: doNamespaces.map((ns) => ({
				id: ns.id,
				isActive:
					currentPath === `/do/${ns.className}` ||
					currentPath.startsWith(`/do/${ns.className}/`),
				label: ns.className,
				link: {
					params: { className: ns.className },
					search: workerSearch,
					to: "/do/$className",
				},
			})),
			title: "Durable Objects",
		},
		{
			emptyLabel: "No namespaces",
			groupId: "kv",
			icon: KVIcon,
			items: kvNamespaces.map((ns) => ({
				id: ns.id,
				isActive: currentPath === `/kv/${ns.id}`,
				label: ns.bindingName,
				link: {
					params: { namespaceId: ns.id },
					search: workerSearch,
					to: "/kv/$namespaceId",
				},
			})),
			title: "KV Namespaces",
		},
		{
			emptyLabel: "No buckets",
			groupId: "r2",
			icon: R2Icon,
			items: r2Buckets.map((bucket) => ({
				id: bucket.id,
				isActive:
					currentPath === `/r2/${bucket.id}` ||
					currentPath.startsWith(`/r2/${bucket.id}/`),
				label: bucket.bindingName,
				link: {
					params: { bucketName: bucket.id },
					search: workerSearch,
					to: "/r2/$bucketName",
				},
			})),
			title: "R2 Buckets",
		},
		{
			emptyLabel: "No workflows",
			groupId: "workflows",
			icon: WorkflowsIcon,
			items: workflows.map((wf) => ({
				id: wf.id,
				isActive:
					currentPath === `/workflows/${wf.id}` ||
					currentPath.startsWith(`/workflows/${wf.id}/`),
				label: wf.bindingName,
				link: {
					params: { workflowName: wf.id },
					search: workerSearch,
					to: "/workflows/$workflowName",
				},
			})),
			title: "Workflows",
		},
		{
			emptyLabel: "No email",
			groupId: "email",
			icon: EnvelopeSimpleIcon,
			items: [
				{
					id: "sending",
					isActive: currentPath === "/email/sending",
					label: "Sending",
					link: { params: {}, search: workerSearch, to: "/email/sending" },
				},
				{
					id: "routing",
					isActive:
						currentPath === "/email/routing" ||
						currentPath.startsWith("/email/routing/"),
					label: "Routing",
					link: { params: {}, search: workerSearch, to: "/email/routing" },
				},
			],
			title: "Email",
		},
		{
			emptyLabel: "",
			groupId: "cron-triggers",
			icon: ClockCountdownIcon,
			items: [
				{
					id: "configured-crons",
					isActive: currentPath === "/cron-triggers/configured",
					label: "Configured Crons",
					link: {
						params: {},
						search: workerSearch,
						to: "/cron-triggers/configured",
					},
				},
				{
					id: "ad-hoc-triggers",
					isActive: currentPath === "/cron-triggers/ad-hoc",
					label: "Ad-Hoc Triggers",
					link: {
						params: {},
						search: workerSearch,
						to: "/cron-triggers/ad-hoc",
					},
				},
			],
			title: "Cron Triggers",
		},
		{
			emptyLabel: "No Flagship apps",
			groupId: "flagship",
			icon: FlagBannerIcon,
			items: flagshipApps.map((app) => ({
				id: `${app.id}:${app.bindingName}`,
				isActive: currentPath === `/flagship/${app.id}`,
				label: app.bindingName,
				link: {
					params: { appId: app.id },
					search: workerSearch,
					to: "/flagship/$appId",
				},
			})),
			title: "Flagship",
		},
	];
	return { primaryGroups, resourceGroups };
}
