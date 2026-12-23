import {
	DurableObject,
	WorkerEntrypoint,
	WorkflowEntrypoint,
} from "cloudflare:workers";
import { formatGreeting } from "./greeting";
import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";

declare const __APP_VERSION__: string;

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (url.pathname === "/greet") {
			const name = url.searchParams.get("name") ?? "World";
			return new Response(formatGreeting(env.GREETING, name));
		}
		if (url.pathname === "/count") {
			const name = url.searchParams.get("name") ?? "default";
			// `cf workers types` leaves bindings to this Worker's own classes untyped
			const counters = env.COUNTER as DurableObjectNamespace<Counter>;
			const count = await counters.getByName(name).increment();
			return new Response(String(count));
		}
		if (url.pathname === "/greet-later") {
			const name = url.searchParams.get("name") ?? "World";
			const instance = await env.GREETINGS.create({ params: { name } });
			return Response.json({ id: instance.id });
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

export class Counter extends DurableObject<Env> {
	count = 0;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		void ctx.blockConcurrencyWhile(async () => {
			this.count = (await ctx.storage.get<number>("count")) ?? 0;
		});
	}

	async increment() {
		this.count++;
		await this.ctx.storage.put("count", this.count);
		return this.count;
	}

	whoAmI() {
		return this.ctx.id.name ?? this.ctx.id.toString();
	}

	async resetLater(afterMillis: number) {
		await this.ctx.storage.setAlarm(Date.now() + afterMillis);
	}

	async alarm() {
		this.count = 0;
		await this.ctx.storage.put("count", this.count);
	}
}

export class GreetingWorkflow extends WorkflowEntrypoint<
	Env,
	{ name: string }
> {
	async run(event: WorkflowEvent<{ name: string }>, step: WorkflowStep) {
		const greeting = await step.do("format greeting", async () =>
			formatGreeting(this.env.GREETING, event.payload.name)
		);
		await step.sleep("wait a bit", "1 minute");
		return { greeting };
	}
}
