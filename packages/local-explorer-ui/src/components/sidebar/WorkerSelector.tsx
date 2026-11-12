import { Tooltip, DropdownMenu, Badge, useSidebar, cn } from "@cloudflare/kumo";
import {
	CheckIcon,
	TerminalIcon,
	CaretUpDownIcon,
} from "@phosphor-icons/react";
import { useState, type JSX } from "react";
import type { LocalExplorerWorker } from "../../api";

export type { LocalExplorerWorker };

interface WorkerSelectorProps {
	workers: LocalExplorerWorker[];
	selectedWorker: string;
	onWorkerChange: (workerName: string) => void;
}

export function WorkerSelector({
	workers,
	selectedWorker,
	onWorkerChange,
}: WorkerSelectorProps): JSX.Element {
	const sidebar = useSidebar();

	const [open, setOpen] = useState(false);

	// Find the current worker that is hosting this explorer (isSelf = true)
	const selfWorker = workers.find((w) => w.isSelf);

	return (
		<div className={cn("w-full *:block *:w-full")}>
			<Tooltip
				content={selectedWorker}
				open={sidebar.open ? false : undefined}
				side="right"
			>
				<DropdownMenu open={open} onOpenChange={setOpen}>
					<DropdownMenu.Trigger
						render={
							<button
								aria-label={`Selected worker: ${selectedWorker}`}
								className={cn(
									"flex w-full cursor-pointer items-center justify-between gap-2 overflow-hidden rounded-md px-2 text-sm transition-colors outline-none",
									sidebar.open
										? "h-9 bg-kumo-base text-kumo-default ring-1 ring-kumo-fill ring-inset hover:bg-kumo-fill data-popup-open:ring-kumo-brand"
										: "h-8 text-kumo-subtle hover:bg-kumo-fill hover:text-kumo-default data-popup-open:bg-kumo-fill data-popup-open:text-kumo-default"
								)}
								type="button"
							>
								<span className="flex min-w-0 items-center gap-2">
									<TerminalIcon className="shrink-0 text-kumo-subtle" />
									<span
										className={cn(
											"truncate transition-opacity duration-150",
											sidebar.open ? "opacity-100" : "opacity-0"
										)}
									>
										{selectedWorker}
									</span>
								</span>
								<CaretUpDownIcon
									className={cn(
										"h-3.5 w-3.5 shrink-0 text-kumo-subtle transition-opacity duration-150",
										sidebar.open ? "opacity-100" : "opacity-0"
									)}
								/>
							</button>
						}
					/>

					<DropdownMenu.Content
						align="start"
						className="z-100 max-h-72 min-w-48 overflow-y-auto"
						side={sidebar.open ? "bottom" : "right"}
						sideOffset={sidebar.open ? 4 : 8}
					>
						<DropdownMenu.Group>
							<DropdownMenu.Label className="px-2 py-1.5 text-xs font-medium text-kumo-subtle">
								Worker
							</DropdownMenu.Label>
							{workers.map((worker) => {
								const isSelected = selectedWorker === worker.name;

								return (
									<DropdownMenu.Item
										icon={
											isSelected ? (
												<CheckIcon className="h-3.5 w-3.5" />
											) : (
												<TerminalIcon className="h-3.5 w-3.5 text-kumo-subtle" />
											)
										}
										key={worker.name}
										onClick={() => {
											onWorkerChange(worker.name);
										}}
									>
										<span className="flex items-center gap-2">
											<span className="truncate">{worker.name}</span>
											{worker.isSelf && selfWorker && (
												<Badge variant="info">Host</Badge>
											)}
										</span>
									</DropdownMenu.Item>
								);
							})}
						</DropdownMenu.Group>
					</DropdownMenu.Content>
				</DropdownMenu>
			</Tooltip>
		</div>
	);
}
