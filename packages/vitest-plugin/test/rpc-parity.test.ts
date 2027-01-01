import dedent from "ts-dedent";
import { test, vitestConfig } from "./helpers";

// The plugin wraps users' classes, so it has to reimplement how `workerd` looks
// up RPC members. This runs the same calls on the same classes through the
// plugin and on an auxiliary Worker, which `workerd` runs without the plugin.
test("RPC calls behave the same with and without the plugin", async ({
	expect,
	seed,
	vitestRun,
}) => {
	const compatibility = {
		compatibilityDate: "2025-12-02",
		compatibilityFlags: ["nodejs_compat"],
	};
	await seed({
		"vitest.config.mts": vitestConfig({
			wrangler: { configPath: "./wrangler.jsonc" },
			miniflare: {
				...compatibility,
				serviceBindings: {
					PLAIN_ENTRYPOINT: { name: "plain", entrypoint: "Entrypoint" },
				},
				durableObjects: {
					PLAIN_OBJECT: { className: "TestObject", scriptName: "plain" },
				},
				workers: [
					{
						...compatibility,
						name: "plain",
						modules: true,
						scriptPath: "classes.mjs",
						durableObjects: { SELF: "TestObject" },
					},
				],
			},
		}),
		"wrangler.jsonc": JSON.stringify({
			name: "test-worker",
			main: "./index.ts",
			compatibility_date: compatibility.compatibilityDate,
			compatibility_flags: compatibility.compatibilityFlags,
			durable_objects: {
				bindings: [{ name: "OBJECT", class_name: "TestObject" }],
			},
			migrations: [{ tag: "v1", new_classes: ["TestObject"] }],
		}),
		"index.ts": dedent`
			export { Entrypoint, Other, TestObject } from "./classes.mjs";
			export default { fetch() { return new Response("ok"); } };
		`,
		"classes.mjs": dedent /* javascript */ `
			import { DurableObject, RpcStub, RpcTarget, WorkerEntrypoint } from "cloudflare:workers";

			class Target extends RpcTarget {
				own = "own";
				#secret = "secret";
				get name() { return "target"; }
				get length() { return 3; }
				get child() { return new Target(); }
				get missingValue() { return undefined; }
				secret() { return this.#secret; }
				add(a, b) { return a + b; }
			}
			class Plain { method() { return "plain"; } }

			export class Other extends WorkerEntrypoint {
				get value() { return 42; }
				get target() { return new Target(); }
				greet() { return "hello"; }
			}

			// The same members on an entrypoint and on a Durable Object
			const withMembers = (Base) => class extends Base {
				field = "field";
				constructor(ctx, env) {
					super(ctx, env);
					Object.defineProperty(this, "shadowed", { value: () => "instance" });
				}
				shadowed() { return "prototype"; }
				readField() { return this?.field ?? "no receiver"; }
				makeCounter() { return { count: 1, increment() { return ++this.count; } }; }
				get target() { return new Target(); }
				get object() {
					return {
						name: "object", number: 5, nothing: null, list: [1], instance: new Plain(),
						missingValue: undefined, nested: { target: new Target() }, count: 1, increment() { return ++this.count; },
					};
				}
				get callable() { return Object.assign((x) => x * 2, { triple: (x) => x * 3 }); }
				get undefinedValue() { return undefined; }
				get list() { return ["a"]; }
				get promise() { return Promise.resolve(new Target()); }
				get rejecting() { return Promise.reject(new RangeError("promise rejected")); }
				get throwing() { throw new RangeError("getter failed"); }
				get stub() { return new RpcStub(new Target()); }
				get service() { return this.ctx.exports.Other; }
				get proxiedStub() { return new Proxy(new RpcStub(new Target()), {}); }
				get proxiedService() { return new Proxy(this.ctx.exports.Other, {}); }
				get forwardedValue() { return this.ctx.exports.Other.value; }
				get forwardedTarget() { return this.ctx.exports.Other.target; }
				get forwardedMissing() { return this.ctx.exports.Other.missing; }
				get durableObject() {
					const namespace = this.ctx.exports.TestObject;
					return namespace.get(namespace.newUniqueId());
				}
				get proxy() {
					return new Proxy(new Target(), {
						get: (target, key) => key === "dynamic" ? () => "dynamic" : Reflect.get(target, key, target),
					});
				}
			};

			export class Entrypoint extends withMembers(WorkerEntrypoint) {}
			export class TestObject extends withMembers(DurableObject) {
				value = 0;
				increment() { return ++this.value; }
				get current() { return this.value; }
				get next() { return ++this.value; }
				get snapshot() { const value = this.value; return { get: () => value }; }
			}
			export default { fetch() { return new Response("ok"); } };
		`,
		"index.test.ts": dedent /* javascript */ `
			import { env, exports } from "cloudflare:workers";
			import { describe, expect, it } from "vitest";

			const succeeding = {
				"method of an RpcTarget": (stub) => stub.target.add(1, 2),
				"method using a private field": (stub) => stub.target.secret(),
				"members named after function properties": async (stub) =>
					[await stub.target.name, await stub.target.length, await stub.object.name],
				"nested RpcTarget": (stub) => stub.target.child.child.add(1, 2),
				"nested plain object": (stub) => stub.object.nested.target.add(1, 2),
				"receiver of a plain object's method": (stub) => stub.object.increment(),
				"receiver of a returned object's method": (stub) => stub.makeCounter().increment(),
				"method read before it is called": async (stub) => { const method = await stub.readField; return method(); },
				"undefined property of a plain object": (stub) => stub.object.missingValue,
				"function": (stub) => stub.callable(2),
				"function property": (stub) => stub.callable.triple(2),
				"function read before its property is called": async (stub) => { const fn = await stub.callable; return fn.triple(2); },
				"stub": (stub) => stub.stub.child.add(1, 2),
				"service binding": (stub) => stub.service.greet(),
				"nested property of a service binding": (stub) => stub.service.target.add(1, 2),
				"value forwarded from a service binding": (stub) => stub.forwardedValue,
				"target forwarded from a service binding": async (stub) => { const target = await stub.forwardedTarget; return target.add(1, 2); },
				"Durable Object stub": (stub) => stub.durableObject.increment(),
				"proxied RpcTarget": (stub) => stub.proxy.dynamic(),
			};
			const failing = {
				"missing member": (stub) => stub.missing(),
				"member of a missing member": (stub) => stub.missing.method(),
				"getter returning undefined": (stub) => stub.undefinedValue,
				"nested getter returning undefined": (stub) => stub.target.missingValue,
				"instance property shadowing a method": (stub) => stub.shadowed(),
				"instance property of an RpcTarget": (stub) => stub.target.own,
				"calling a value": (stub) => stub.object.number(),
				"member of an array": (stub) => stub.list.slice(),
				"member of a nested array": (stub) => stub.object.list.slice(),
				"member of a class instance": (stub) => stub.object.instance.method(),
				"member of null": (stub) => stub.object.nothing.method(),
				"member of a promise": (stub) => stub.promise.add(1, 2),
				"calling a promise": (stub) => stub.promise(),
				"member of a proxied stub": (stub) => stub.proxiedStub.add(1, 2),
				"member of a proxied service binding": (stub) => stub.proxiedService.greet(),
				"rejecting getter": (stub) => stub.rejecting,
				"throwing getter": (stub) => stub.throwing,
				"member of a throwing getter": (stub) => stub.throwing.method(),
				"missing member of a stub": (stub) => stub.stub.missing(),
				"missing value forwarded from a service binding": (stub) => stub.forwardedMissing,
				"member of a forwarded target": (stub) => stub.forwardedTarget.add(1, 2),
				"native property of a Durable Object stub": (stub) => stub.durableObject.id,
			};
			const ordering = {
				"calls see earlier calls": async (stub) => {
					const increments = Array.from({ length: 50 }, () => stub.increment());
					const seen = await stub.snapshot.get();
					await Promise.all(increments);
					return seen;
				},
				"concurrent reads": async (stub) => {
					const results = [];
					for (let i = 0; i < 20; i++) results.push(...await Promise.all([stub.next, stub.next, stub.next]));
					return results;
				},
			};

			async function getOutcome(run, stub) {
				try {
					return { value: await run(stub) };
				} catch (error) {
					return { error: error.name + ": " + error.message };
				}
			}
			const newObject = (namespace) => namespace.get(namespace.newUniqueId());

			// The run fails if the error for the first member is reported as an unhandled rejection.
			it("handles errors that workerd doesn't wait for", async () => {
				const stub = newObject(env.OBJECT);
				await expect(async () => await stub.field.connect).rejects.toThrow("reserved method");
				await stub.increment();
			});

			describe.each([
				["WorkerEntrypoint", () => [exports.Entrypoint, env.PLAIN_ENTRYPOINT], { succeeding, failing }],
				["DurableObject", () => [newObject(env.OBJECT), newObject(env.PLAIN_OBJECT)], { succeeding: { ...succeeding, ...ordering }, failing }],
			])("%s", (_, getStubs, cases) => {
				// Without this, the comparisons below would pass if the plugin didn't wrap the classes.
				it("runs in the plugin's wrapper", async () => {
					const [wrapped, plain] = getStubs();
					const hint = "Only properties and methods defined on the prototype can be accessed over RPC.";
					await expect(wrapped.field).rejects.toThrow(hint);
					await expect(plain.field).rejects.not.toThrow(hint);
				});
				// Vitest calls the property, since RPC properties look like functions.
				it("reports the error of a rejecting getter to expect().rejects", async () => {
					await expect(getStubs()[0].rejecting).rejects.toThrow("promise rejected");
				});
				it.each(Object.entries(cases.succeeding))("succeeds: %s", async (_, run) => {
					const [wrapped, plain] = getStubs();
					const expected = await getOutcome(run, plain);
					expect(expected).toHaveProperty("value");
					expect(await getOutcome(run, wrapped)).toEqual(expected);
				});
				it.each(Object.entries(cases.failing))("fails: %s", async (_, run) => {
					const [wrapped, plain] = getStubs();
					const expected = await getOutcome(run, plain);
					expect(expected).toHaveProperty("error");
					expect(await getOutcome(run, wrapped)).toEqual(expected);
				});
			});
		`,
	});

	const result = await vitestRun();
	expect(await result.exitCode, result.stdout + result.stderr).toBe(0);
});
