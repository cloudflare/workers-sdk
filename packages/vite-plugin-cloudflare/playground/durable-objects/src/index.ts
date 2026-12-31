import { DurableObject, RpcTarget } from "cloudflare:workers";

interface Env {
	COUNTERS: DurableObjectNamespace<Counter>;
	LEGACY: DurableObjectNamespace;
}

class LogReader extends RpcTarget {
	#log: string[];
	instanceProperty = "instance property";

	constructor(log: string[]) {
		super();
		this.#log = log;
	}

	get size() {
		return this.#log.length;
	}

	first() {
		return this.#log[0];
	}
}

export class Counter extends DurableObject {
	#log: string[] = [];

	get log() {
		return {
			name: "log",
			prefix: "log: ",
			record: (value: string) => this.record(value),
			format(value: string) {
				return this.prefix + value;
			},
			nested: { deep: () => "deep" },
			reader: new LogReader(this.#log),
			entries: this.#log,
			fetch: () => "fetch",
			get broken(): { method(): void } {
				throw new Error("broken getter");
			},
		};
	}

	async getCounterValue() {
		const value = ((await this.ctx.storage.get("value")) as number) || 0;

		return value;
	}

	record(value: string) {
		this.#log.push(value);
	}

	getLog() {
		return this.#log;
	}

	async increment(amount = 1) {
		let value = ((await this.ctx.storage.get("value")) as number) || 0;
		value += amount;
		await this.ctx.storage.put("value", value);

		return value;
	}

	async decrement(amount = 1) {
		let value = ((await this.ctx.storage.get("value")) as number) || 0;
		value -= amount;
		await this.ctx.storage.put("value", value);

		return value;
	}
}

// Included to ensure that classes that don't extent `DurableObject` are also supported
export class Legacy {
	fetch() {
		return new Response("Legacy Durable Object");
	}
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url);

		if (url.pathname === "/legacy") {
			const id = env.LEGACY.idFromName("test");
			const stub = env.LEGACY.get(id);

			return stub.fetch(request);
		}

		if (url.pathname === "/rpc-nested") {
			const stub = env.COUNTERS.get(env.COUNTERS.newUniqueId());
			const { log } = stub;
			await log.record("a");

			const calls: Record<string, () => unknown> = {
				name: () => log.name,
				format: () => log.format("a"),
				deep: () => log.nested.deep(),
				readerSize: () => log.reader.size,
				readerFirst: () => log.reader.first(),
				instanceProperty: () => log.reader.instanceProperty,
				array: () => log.entries.at(0),
				// @ts-expect-error -- the property doesn't exist
				missing: () => log.missing(),
				inherited: () => log.nested.deep.call(undefined),
				// @ts-expect-error -- the property is a string
				notAFunction: () => log.name(),
				reserved: () => log.fetch(),
				broken: () => log.broken.method(),
			};
			const results: Record<string, unknown> = {};

			for (const [name, call] of Object.entries(calls)) {
				try {
					results[name] = await call();
				} catch (error) {
					results[name] = String(error);
				}
			}

			return Response.json(results);
		}

		if (url.pathname === "/rpc-ordering") {
			const nested = url.searchParams.has("nested");
			const name = url.searchParams.get("name") ?? crypto.randomUUID();
			const calls = 100;
			const id = env.COUNTERS.idFromName(name);
			const stub = env.COUNTERS.get(id);
			const promises: Promise<void>[] = [];

			for (let i = 0; i < calls; i++) {
				promises.push(
					nested && i % 2 === 0
						? stub.log.record(`call-${i}`)
						: stub.record(`call-${i}`)
				);
			}

			await Promise.all(promises);

			const actual = await stub.getLog();
			const expected = Array.from({ length: calls }, (_, i) => `call-${i}`);
			return Response.json({
				actual,
				expected,
				inOrder: JSON.stringify(actual) === JSON.stringify(expected),
			});
		}

		const name = url.searchParams.get("name");

		if (!name) {
			return new Response(
				"Select a Durable Object to contact by using the `name` URL query string parameter, for example, ?name=A"
			);
		}

		const id = env.COUNTERS.idFromName(name);
		const stub = env.COUNTERS.get(id);
		let count = null;

		switch (url.pathname) {
			case "/increment":
				count = await stub.increment();
				break;
			case "/decrement":
				count = await stub.decrement();
				break;
			case "/":
				count = await stub.getCounterValue();
				break;
			default:
				return new Response("Not found", { status: 404 });
		}

		return new Response(`Durable Object '${name}' count: ${count}`);
	},
} satisfies ExportedHandler<Env>;
