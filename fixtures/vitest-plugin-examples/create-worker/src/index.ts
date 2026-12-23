import { WorkerEntrypoint } from "cloudflare:workers";
import { formatGreeting } from "./greeting";

declare const __APP_VERSION__: string;

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (url.pathname === "/greet") {
			const name = url.searchParams.get("name") ?? "World";
			return new Response(formatGreeting(env.GREETING, name));
		}
		if (url.pathname === "/version") {
			return new Response(__APP_VERSION__);
		}
		if (url.pathname === "/weather") {
			const response = await fetch("https://weather.example.com/today");
			return new Response(`Today: ${await response.text()}`);
		}
		return new Response("Not Found", { status: 404 });
	},
	async scheduled(controller) {
		if (controller.cron !== "0 0 * * *") {
			throw new Error(`Unexpected cron: ${controller.cron}`);
		}
	},
	async queue(batch) {
		for (const message of batch.messages) {
			if (typeof message.body === "string") {
				message.ack();
			} else {
				message.retry();
			}
		}
	},
} satisfies ExportedHandler<Env>;

export class Greeter extends WorkerEntrypoint<Env, { tenant: string }> {
	greet(name: string) {
		return formatGreeting(this.env.GREETING, name, this.ctx.props.tenant);
	}
}
