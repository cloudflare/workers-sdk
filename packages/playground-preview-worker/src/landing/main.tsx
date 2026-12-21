import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Landing } from "./landing";
import "./landing.css";

// Kumo reads the colour scheme from `data-mode` rather than the media query.
const darkMode = window.matchMedia("(prefers-color-scheme: dark)");
function applyColorMode(): void {
	document.documentElement.dataset.mode = darkMode.matches ? "dark" : "light";
}
applyColorMode();
darkMode.addEventListener("change", applyColorMode);

const root = document.getElementById("root");
if (root) {
	createRoot(root).render(
		<StrictMode>
			<Landing />
		</StrictMode>
	);
}
