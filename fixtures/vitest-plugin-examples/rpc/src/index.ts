import {
	DurableObject,
	RpcStub,
	RpcTarget,
	WorkerEntrypoint,
} from "cloudflare:workers";
import { Counter } from "./counter";

export class TestObject extends DurableObject<Env> {
	#value: number = 0;
	#log: string[] = [];

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.overriddenPrototypeMethod = () => "instance";
		void ctx.blockConcurrencyWhile(async () => {
			this.#value = (await ctx.storage.get("count")) ?? 0;
		});
	}

	get value() {
		return this.#value;
	}

	increment(by = 1) {
		this.#value += by;
		void this.ctx.storage.put("count", this.#value);
		return this.#value;
	}

	scheduleReset(afterMillis: number) {
		void this.ctx.storage.setAlarm(Date.now() + afterMillis);
	}

	record(value: string) {
		this.#log.push(value);
	}

	getLog() {
		return this.#log;
	}

	async recordFromDurableObject(targetName: string, calls: number) {
		const id = this.ctx.exports.TestObject.idFromName(targetName);
		const stub = this.ctx.exports.TestObject.get(id);
		const promises: Promise<void>[] = [];

		for (let i = 0; i < calls; i++) {
			promises.push(stub.record(`call-${i}`));
		}

		await Promise.all(promises);
		return stub.getLog();
	}

	async fetch(request: Request) {
		return Response.json({
			source: "TestObject",
			method: request.method,
			url: request.url,
			ctxWaitUntil: typeof this.ctx.waitUntil,
			envKeys: Object.keys(this.env).sort(),
		});
	}

	overriddenPrototypeMethod() {
		return "prototype";
	}

	getCounter() {
		return new Counter(0);
	}

	getObject() {
		return { hello: "world" };
	}

	get counter() {
		return Object.assign(new Counter(this.#value), {
			[Symbol.dispose]: () => this.record("disposed"),
		});
	}

	get snapshot() {
		const value = this.#value;
		return { get: () => value };
	}

	get counterStub() {
		return new RpcStub(new Counter(1));
	}

	get settings() {
		return {
			setValue: (value: number) => {
				this.#value = value;
			},
		};
	}

	alarm() {
		this.#value = 0;
		void this.ctx.storage.put("count", this.#value);
	}

	instanceProperty = "👻";
}

export class ProxiedTestObject extends DurableObject<Env> {
	#value = "private value";

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		return new Proxy(this, {
			get(target, key, receiver) {
				const value = Reflect.get(target, key, receiver);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
	}

	readPrivateValue() {
		return this.#value;
	}
}

export const testNamedHandler = <ExportedHandler<Env>>{
	fetch(request, env, ctx) {
		return Response.json({
			source: "testNamedHandler",
			method: request.method,
			url: request.url,
			ctxWaitUntil: typeof ctx.waitUntil,
			envKeys: Object.keys(env).sort(),
		});
	},
};

export class TestNamedEntrypoint extends WorkerEntrypoint<Env> {
	fetch(request: Request) {
		return Response.json({
			source: "TestNamedEntrypoint",
			method: request.method,
			url: request.url,
			ctxWaitUntil: typeof this.ctx.waitUntil,
			envKeys: Object.keys(this.env).sort(),
		});
	}

	ping() {
		return "pong";
	}

	getCounter() {
		return new Counter(0);
	}

	get counter() {
		return new Counter(1);
	}

	get api() {
		return {
			greet: (name: string) => `hello ${name}`,
			makeTally: () => ({
				count: 1,
				increment() {
					return ++this.count;
				},
			}),
			nested: { counter: new Counter(2) },
		};
	}

	get remote() {
		return { counter: new RpcStub(new Counter(1)) };
	}

	get counterStub() {
		return new RpcStub(new Counter(1));
	}

	get service() {
		return this.ctx.exports.TestSuperEntrypoint;
	}

	get profile() {
		return { name: "Ada", length: 3 };
	}

	get double() {
		return Object.assign((value: number) => value * 2, {
			twice: (value: number) => value * 4,
		});
	}

	get promisedCounter() {
		return Promise.resolve(new Counter(1));
	}

	get bindings() {
		const { TestSuperEntrypoint, TestObject } = this.ctx.exports;
		return {
			service: TestSuperEntrypoint,
			object: TestObject.get(TestObject.newUniqueId()),
		};
	}

	get virtual() {
		return new Proxy(new Counter(1), {
			get(target, key, receiver) {
				return key === "ping"
					? () => "pong"
					: Reflect.get(target, key, receiver);
			},
		}) as Counter & { ping(): string };
	}

	get fruits() {
		return ["apple", "pear"];
	}

	async recordFromWorkerEntrypoint(targetName: string, calls: number) {
		const id = this.ctx.exports.TestObject.idFromName(targetName);
		const stub = this.ctx.exports.TestObject.get(id);
		const promises: Promise<void>[] = [];

		for (let i = 0; i < calls; i++) {
			promises.push(stub.record(`call-${i}`));
		}

		await Promise.all(promises);
		return stub.getLog();
	}
}

export class TestSuperEntrypoint extends WorkerEntrypoint<Env> {
	superMethod() {
		return "🦸";
	}
}

let lastController: ScheduledController | undefined;
export default class TestDefaultEntrypoint extends TestSuperEntrypoint {
	async fetch(request: Request) {
		return Response.json({
			source: "TestDefaultEntrypoint",
			method: request.method,
			url: request.url,
			ctxWaitUntil: typeof this.ctx.waitUntil,
			envKeys: Object.keys(this.env).sort(),
		});
	}

	async scheduled(controller: ScheduledController) {
		lastController = controller;
	}

	get lastControllerCron() {
		return lastController?.cron;
	}

	sum(...args: number[]) {
		return args.reduce((acc, value) => acc + value, 0);
	}

	backgroundWrite(key: string, value: string) {
		this.ctx.waitUntil(this.env.KV_NAMESPACE.put(key, value));
	}

	async read(key: string) {
		return this.env.KV_NAMESPACE.get(key);
	}

	createCounter(value = 0) {
		return new Counter(value);
	}

	instanceProperty = "👻";
	instanceMethod = () => "👻";
}
