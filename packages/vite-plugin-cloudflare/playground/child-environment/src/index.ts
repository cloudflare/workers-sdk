import { getDependencyEntries } from "./dependency-entries";

declare global {
	// In real world usage, this is accessed by `@vitejs/plugin-rsc`
	function __VITE_ENVIRONMENT_RUNNER_IMPORT__(
		environmentName: string,
		id: string
	): Promise<unknown>;
}

export default {
	async fetch(request) {
		const { pathname } = new URL(request.url);
		if (pathname === "/parent-dependencies") {
			return Response.json(await getDependencyEntries());
		}

		const childEnvironmentEntry = "./child/child-environment-module.js";
		const childEnvironmentModule =
			(await (typeof __VITE_ENVIRONMENT_RUNNER_IMPORT__ === "function"
				? __VITE_ENVIRONMENT_RUNNER_IMPORT__(
						"child",
						"./src/child-environment-module"
					)
				: import(/* @vite-ignore */ childEnvironmentEntry))) as {
				additionalModule: string;
				assetUrl: string;
				getDependencyEntries: typeof getDependencyEntries;
				getMessage: () => string;
			};

		if (pathname === "/child-dependencies") {
			return Response.json(await childEnvironmentModule.getDependencyEntries());
		}
		if (pathname === "/imported-asset") {
			return new Response(childEnvironmentModule.assetUrl);
		}

		return new Response(
			pathname === "/additional-module"
				? childEnvironmentModule.additionalModule
				: childEnvironmentModule.getMessage()
		);
	},
} satisfies ExportedHandler;
