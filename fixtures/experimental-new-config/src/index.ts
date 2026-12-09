import { env } from "cloudflare:workers";

export default {
	fetch(): Response {
		return new Response(env.MY_TEXT);
	},
} satisfies ExportedHandler;
