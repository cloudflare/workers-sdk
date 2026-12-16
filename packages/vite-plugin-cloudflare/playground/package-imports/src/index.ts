// `#cloudflare-types/workers` is mapped in this Worker's `package.json` `imports`
import { env, WorkerEntrypoint } from "#cloudflare-types/workers";

export default class extends WorkerEntrypoint {
	override async fetch() {
		return Response.json({ greeting: env.GREETING });
	}

	// Worker B's code is type-checked in this Worker's project too, but its
	// `#cloudflare-types/workers` import still resolves to Worker B's types
	async greetFromWorkerB(): Promise<"Hello from Worker B"> {
		return env.WORKER_B.greet();
	}
}
