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

		const childEnvironmentModule = (await __VITE_ENVIRONMENT_RUNNER_IMPORT__(
			"child",
			"./src/child-environment-module"
		)) as {
			getDependencyEntries: typeof getDependencyEntries;
			getMessage: () => string;
		};

		if (pathname === "/child-dependencies") {
			return Response.json(await childEnvironmentModule.getDependencyEntries());
		}

		return new Response(childEnvironmentModule.getMessage());
	},
} satisfies ExportedHandler;
