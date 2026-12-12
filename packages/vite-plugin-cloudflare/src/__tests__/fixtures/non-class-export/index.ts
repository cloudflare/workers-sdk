// A function that isn't a Durable Object, WorkerEntrypoint or WorkflowEntrypoint class,
// like the helpers exported by `@tanstack/react-start/server-entry`
export function helper() {}

export default {
	async fetch() {
		return new Response("Hello World!");
	},
};
