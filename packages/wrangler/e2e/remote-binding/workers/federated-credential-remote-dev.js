export default {
	async fetch(request, env) {
		try {
			const response = await env.AWS.fetch("https://example.com/");
			return new Response(await response.text());
		} catch (error) {
			return new Response(String(error?.message ?? error));
		}
	},
};
