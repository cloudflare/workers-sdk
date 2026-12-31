export default {
	async fetch() {
		return new Response("Hello from the Worker");
	},
} satisfies ExportedHandler;
