// `#cloudflare/workers` is mapped in this Worker's `package.json` `imports`
import { env, WorkerEntrypoint } from "#cloudflare/workers";

export default class extends WorkerEntrypoint {
	override async fetch() {
		return Response.json({ greeting: env.GREETING });
	}

	greet() {
		return env.GREETING;
	}
}
