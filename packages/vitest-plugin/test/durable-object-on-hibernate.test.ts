import dedent from "ts-dedent";
import { test, vitestConfig } from "./helpers";

test("forwards [onHibernate] on eviction, preserves read-once semantics, and handles shadowed .call", async ({
	expect,
	seed,
	vitestRun,
}) => {
	await seed({
		"vitest.config.mts": vitestConfig({
			wrangler: { configPath: "./wrangler.jsonc" },
			miniflare: {},
		}),
		"wrangler.jsonc": JSON.stringify({
			name: "on-hibernate-test",
			main: "./index.ts",
			compatibility_date: "2026-10-19",
			compatibility_flags: ["experimental"],
			durable_objects: {
				bindings: [
					{ name: "CHECKPOINT", class_name: "CheckpointDurableObject" },
					{ name: "SHADOWED_CALL", class_name: "ShadowedCallDurableObject" },
					{ name: "PLAIN", class_name: "PlainDurableObject" },
				],
			},
			exports: {
				CheckpointDurableObject: {
					type: "durable-object",
					storage: "sqlite",
				},
				ShadowedCallDurableObject: {
					type: "durable-object",
					storage: "sqlite",
				},
				PlainDurableObject: {
					type: "durable-object",
					storage: "sqlite",
				},
			},
		}),
		"index.ts": dedent`
			import { onHibernate } from "cloudflare:durable-objects";
			import { DurableObject } from "cloudflare:workers";

			export class CheckpointDurableObject extends DurableObject {
				pending = 0;

				increment(by = 1) {
					this.pending += by;
					return this.pending;
				}

				replaceHook() {
					(this as unknown as Record<PropertyKey, unknown>)[onHibernate] =
						async () => {
							await this.ctx.storage.put("replaced", true);
						};
				}

				onHibernate() {
					return "rpc-method";
				}

				async getState() {
					return {
						saved: (await this.ctx.storage.get<number>("saved")) ?? 0,
						reason: await this.ctx.storage.get<string>("reason"),
						replaced: (await this.ctx.storage.get<boolean>("replaced")) ?? false,
						pending: this.pending,
					};
				}

				async [onHibernate](info: DurableObjectHibernationInfo) {
					const prev = (await this.ctx.storage.get<number>("saved")) ?? 0;
					await this.ctx.storage.put("saved", prev + this.pending);
					await this.ctx.storage.put("reason", info.reason);
				}
			}

			export class ShadowedCallDurableObject extends DurableObject {
				constructor(ctx: DurableObjectState, env: unknown) {
					super(ctx, env);
					const hook = Object.assign(
						async function (
							this: ShadowedCallDurableObject,
							info: DurableObjectHibernationInfo
						) {
							await this.ctx.storage.put("reason", info.reason);
						},
						{
							call() {
								throw new Error("should not invoke shadowed .call()");
							},
						}
					);
					(this as unknown as Record<PropertyKey, unknown>)[onHibernate] = hook;
				}

				async getReason() {
					return this.ctx.storage.get<string>("reason");
				}
			}

			export class PlainDurableObject extends DurableObject {
				inMemory = 0;

				ping() {
					return ++this.inMemory;
				}
			}

			export default {
				fetch() {
					return new Response("ok");
				},
			};
		`,
		"index.test.ts": dedent`
			import { evictAllDurableObjects, evictDurableObject } from "cloudflare:test";
			import { env } from "cloudflare:workers";
			import { it } from "vitest";

			it("runs [onHibernate] on targeted eviction and preserves read-once semantics", async ({
				expect,
			}) => {
				const stub = env.CHECKPOINT.getByName("targeted");

				expect(await stub.increment(5)).toBe(5);
				await stub.replaceHook();

				await evictDurableObject(stub);

				expect(await stub.getState()).toEqual({
					saved: 5,
					reason: "inactive",
					replaced: false,
					pending: 0,
				});
			});

			it("runs [onHibernate] on bulk eviction", async ({ expect }) => {
				const stub = env.CHECKPOINT.getByName("bulk");

				expect(await stub.increment(3)).toBe(3);

				await evictAllDurableObjects();

				expect(await stub.getState()).toEqual({
					saved: 3,
					reason: "inactive",
					replaced: false,
					pending: 0,
				});
			});

			it("preserves string onHibernate RPC method and evicts objects without [onHibernate]", async ({
				expect,
			}) => {
				const checkpointStub = env.CHECKPOINT.getByName("rpc");
				expect(await checkpointStub.onHibernate()).toBe("rpc-method");

				const plainStub = env.PLAIN.getByName("plain");
				expect(await plainStub.ping()).toBe(1);
				await evictDurableObject(plainStub);
				expect(await plainStub.ping()).toBe(1);
			});

			it("invokes [onHibernate] directly even when the hook shadows .call", async ({
				expect,
			}) => {
				const stub = env.SHADOWED_CALL.getByName("shadowed");

				expect(await stub.getReason()).toBeUndefined();
				await evictDurableObject(stub);
				expect(await stub.getReason()).toBe("inactive");
			});
		`,
	});

	const result = await vitestRun();
	expect(await result.exitCode, result.stdout + result.stderr).toBe(0);
});

test("works without the experimental flag without exposing an undefined method", async ({
	expect,
	seed,
	vitestRun,
}) => {
	await seed({
		"vitest.config.mts": vitestConfig({
			wrangler: { configPath: "./wrangler.jsonc" },
			miniflare: {},
		}),
		"wrangler.jsonc": JSON.stringify({
			name: "on-hibernate-no-exp-test",
			main: "./index.ts",
			compatibility_date: "2026-10-19",
			durable_objects: {
				bindings: [{ name: "PLAIN", class_name: "PlainDurableObject" }],
			},
			exports: {
				PlainDurableObject: {
					type: "durable-object",
					storage: "sqlite",
				},
			},
		}),
		"index.ts": dedent`
			import { DurableObject } from "cloudflare:workers";

			export class PlainDurableObject extends DurableObject {
				ping() {
					return "pong";
				}
			}

			export default {
				fetch() {
					return new Response("ok");
				},
			};
		`,
		"index.test.ts": dedent`
			import { env } from "cloudflare:workers";
			import { it } from "vitest";

			it("does not expose an undefined RPC method when experimental is disabled", async ({
				expect,
			}) => {
				const stub = env.PLAIN.getByName("no-exp");
				expect(await stub.ping()).toBe("pong");
				await expect(
					async () =>
						await (stub as unknown as Record<string, () => Promise<unknown>>)[
							"undefined"
						]()
				).rejects.toThrow('The RPC receiver does not implement the method "undefined".');
			});
		`,
	});

	const result = await vitestRun();
	expect(await result.exitCode, result.stdout + result.stderr).toBe(0);
});
