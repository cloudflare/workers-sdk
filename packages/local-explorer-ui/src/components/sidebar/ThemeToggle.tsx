import { Button, DropdownMenu, useSidebar } from "@cloudflare/kumo";
import {
	MonitorIcon,
	MoonIcon,
	SunIcon,
	CheckIcon,
	type Icon,
} from "@phosphor-icons/react";
import * as React from "react";
import {
	saveThemeMode,
	applyThemeMode,
	loadThemeMode,
	type ThemeMode,
} from "../../utils/theme-state";

const THEME_OPTIONS = [
	{ icon: SunIcon, label: "Light", value: "light" },
	{ icon: MoonIcon, label: "Dark", value: "dark" },
	{ icon: MonitorIcon, label: "Auto", value: "system" },
] as const satisfies ReadonlyArray<{
	icon: Icon;
	label: string;
	value: ThemeMode;
}>;

export function ThemeToggle(): React.JSX.Element {
	const sidebar = useSidebar();
	const [themeMode, setThemeMode] = React.useState<ThemeMode>(loadThemeMode);

	const handleSelect = (next: ThemeMode) => {
		saveThemeMode(next);
		applyThemeMode(
			next,
			window.matchMedia("(prefers-color-scheme: dark)").matches
		);
		setThemeMode(next);
	};

	const activeOption =
		THEME_OPTIONS.find((opt) => opt.value === themeMode) ?? THEME_OPTIONS[2];
	const ActiveIcon = activeOption.icon;

	return (
		<DropdownMenu>
			<DropdownMenu.Trigger
				render={
					<Button
						aria-label={`Appearance: ${activeOption.label}`}
						className="size-8.5 justify-center px-0"
						type="button"
						variant="ghost"
						icon={
							<ActiveIcon className="size-4 shrink-0 text-kumo-subtle transition-colors group-hover:text-kumo-default" />
						}
					/>
				}
			/>
			<DropdownMenu.Content
				align={sidebar.open ? "start" : "end"}
				className="z-100 min-w-40"
				side={sidebar.open ? "top" : "right"}
				sideOffset={sidebar.open ? 8 : 12}
			>
				<DropdownMenu.Group>
					<DropdownMenu.Label className="px-2 py-1.5 text-xs font-medium text-kumo-subtle">
						Appearance
					</DropdownMenu.Label>

					{THEME_OPTIONS.map((option) => {
						const OptionIcon = option.icon;
						const isSelected = option.value === themeMode;

						return (
							<DropdownMenu.Item
								className="flex items-center justify-between gap-2"
								key={option.value}
								onClick={() => handleSelect(option.value)}
							>
								<span className="flex items-center gap-2">
									<OptionIcon className="h-4 w-4 text-kumo-subtle" />
									<span>{option.label}</span>
								</span>

								{isSelected && (
									<CheckIcon className="h-3.5 w-3.5 text-kumo-default" />
								)}
							</DropdownMenu.Item>
						);
					})}
				</DropdownMenu.Group>
			</DropdownMenu.Content>
		</DropdownMenu>
	);
}
