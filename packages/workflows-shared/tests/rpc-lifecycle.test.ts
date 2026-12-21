import { createExecutionContext, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, it, vi } from "vitest";
import workerdUnsafe from "workerd:unsafe";
import { WorkflowBinding } from "../src/binding";
import { InstanceEvent, InstanceStatus } from "../src/instance";
import { WorkflowInstanceIntrospectorHandle } from "../src/introspection";
import { normalizeForStorage } from "../src/lib/serialization";
import { WorkflowInstanceModifier } from "../src/modifier";
import { setTestWorkflowCallback } from "./test-entry";
import { runWorkflow, runWorkflowAndAwait } from "./utils";
import type { WorkflowBinding as IntrospectionBinding } from "../src/types";

afterEach(async () => {
	await workerdUnsafe.abortAllDurableObjects();
	vi.restoreAllMocks();
	Reflect.deleteProperty(WorkflowInstanceModifier.prototype, Symbol.dispose);
});

function createBinding(): WorkflowBinding {
	return new WorkflowBinding(createExecutionContext(), {
		ENGINE: env.ENGINE,
		BINDING_NAME: "TEST_WORKFLOW",
		WORKFLOW_NAME: "test-workflow",
	});
}

it("releases the step callback's RPC result and preserves the live data shape", async ({
	expect,
}) => {
	const dispose = vi.fn();
	let result: unknown;
	await runWorkflowAndAwait(crypto.randomUUID(), async (_event, step) => {
		// workers-types rejects symbol keys in RPC results, but workerd disposes
		// results that define `Symbol.dispose`.
		result = await step.do<{
			value: number;
			bytes: Uint8Array<ArrayBuffer>;
		}>("RPC result", async () => ({
			value: 42,
			bytes: new Uint8Array(new ArrayBuffer(8), 2, 2),
			[Symbol.dispose]: dispose,
		}));
	});

	expect(result).toEqual({ value: 42, bytes: new Uint8Array(2) });
	expect(result).toHaveProperty("bytes.byteOffset", 2);
	expect(result).toHaveProperty("bytes.buffer.byteLength", 8);
	// The remote disposer runs asynchronously after the local stub is released.
	await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
});

it.for([false, true])(
	"disposes an introspector's modifier (modified: %s)",
	async (modified, { expect }) => {
		const binding = createBinding();
		await using instance = new WorkflowInstanceIntrospectorHandle(
			binding as unknown as IntrospectionBinding,
			crypto.randomUUID()
		);
		if (modified) {
			await instance.modify((modifier) => modifier.disableSleeps());
		}

		await instance.dispose();
		await expect(
			instance.modify((modifier) => modifier.disableSleeps())
		).rejects.toThrow("RPC stub used after being disposed");
		// The await-using scope calls dispose() again, exercising idempotence.
	}
);

it.for([false, true])(
	"releases the temporary modifier used by create (modified: %s)",
	async (modified, { expect }) => {
		const id = crypto.randomUUID();
		const binding = createBinding();
		const dispose = vi.fn();
		// RPC target disposers are looked up on the prototype.
		Object.defineProperty(WorkflowInstanceModifier.prototype, Symbol.dispose, {
			value: dispose,
			configurable: true,
		});

		const sessionId = await binding.unsafeStartIntrospection();
		try {
			if (modified) {
				await binding.unsafeSetIntrospectionOperations(sessionId, [
					{ type: "disableSleeps" },
				]);
			}
			setTestWorkflowCallback(async () => undefined);
			await binding.create({ id });
			const instance = await binding.get(id);
			await vi.waitUntil(
				async () => (await instance.status()).status === "complete"
			);
			await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
		} finally {
			await binding.unsafeStopIntrospection(sessionId);
			await binding.unsafeAbort(id);
		}
	}
);

it.for([false, true])(
	"aborts after modifier acquisition fails (modify attempted: %s)",
	async (attemptModify, { expect }) => {
		const binding = createBinding();
		const error = new Error("modifier acquisition failed");
		vi.spyOn(binding, "unsafeGetInstanceModifier").mockRejectedValue(error);
		const abort = vi.spyOn(binding, "unsafeAbort");
		const id = crypto.randomUUID();
		{
			await using instance = new WorkflowInstanceIntrospectorHandle(
				binding as unknown as IntrospectionBinding,
				id
			);
			if (attemptModify) {
				await expect(
					instance.modify((modifier) => modifier.disableSleeps())
				).rejects.toBe(error);
			}
			await expect(instance.dispose()).resolves.toBeUndefined();
		}
		expect(abort).toHaveBeenCalledExactlyOnceWith(id, "Instance dispose");
	}
);

it("still reports a modifier disposer failure after aborting", async ({
	expect,
}) => {
	const binding = createBinding();
	const error = new Error("modifier disposal failed");
	vi.spyOn(binding, "unsafeGetInstanceModifier").mockResolvedValue({
		[Symbol.dispose]() {
			throw error;
		},
	});
	const abort = vi.spyOn(binding, "unsafeAbort");
	const id = crypto.randomUUID();
	const instance = new WorkflowInstanceIntrospectorHandle(
		binding as unknown as IntrospectionBinding,
		id
	);
	await expect(instance.dispose()).rejects.toBe(error);
	expect(abort).toHaveBeenCalledExactlyOnceWith(id, "Instance dispose");
});

it.for([
	{ name: "function-valued property", create: () => ({ helper: () => 42 }) },
	{
		name: "function-valued array property",
		create: () => Object.assign([42], { helper: () => 42 }),
	},
])(
	"rejects a non-cloneable step result: $name",
	async ({ create }, { expect }) => {
		// The storage normaliser used to discard extra array properties. They must
		// not let non-serialisable output bypass the step result contract.
		const id = crypto.randomUUID();
		await runWorkflowAndAwait(id, async (_event, step) => {
			await step.do("non-cloneable result", async () => create());
		});
		const engine = env.ENGINE.get(env.ENGINE.idFromName(id));
		const { logs } = await engine.readLogs();
		expect(logs).toContainEqual(
			expect.objectContaining({
				event: InstanceEvent.WORKFLOW_FAILURE,
				metadata: expect.objectContaining({
					error: expect.objectContaining({
						message: expect.stringContaining("not serialisable"),
					}),
				}),
			})
		);
	}
);

it("runs no more steps once a step result can't be stored", async ({
	expect,
}) => {
	// run() sees the step reject (issue #17804), but the instance has already
	// failed: a later step rejects the same way, and returning doesn't
	// complete the instance.
	const id = crypto.randomUUID();
	let laterStepRan = false;
	let laterStepError: unknown;
	await runWorkflowAndAwait(id, async (_event, step) => {
		try {
			await step.do("non-cloneable result", async () => () => 42);
		} catch {
			// Swallowed on purpose.
		}
		try {
			await step.do("later step", async () => {
				laterStepRan = true;
				return "ok";
			});
		} catch (error) {
			laterStepError = error;
		}
		return "done";
	});

	expect(laterStepRan).toBe(false);
	expect(String(laterStepError)).toContain("not serialisable");

	const engine = env.ENGINE.get(env.ENGINE.idFromName(id));
	expect(await engine.getStatus()).toBe(InstanceStatus.Errored);
	const { logs } = await engine.readLogs();
	const events = logs.map((log) => log.event);
	expect(events).toContain(InstanceEvent.WORKFLOW_FAILURE);
	expect(events).not.toContain(InstanceEvent.WORKFLOW_SUCCESS);
});

it.for([
	{ name: "succeeds", fail: false },
	{ name: "throws", fail: true },
])(
	"logs nothing more for a parallel step that $name after another step's result can't be stored",
	async ({ fail }, { expect }) => {
		const id = crypto.randomUUID();
		let attempts = 0;
		let parallelError: unknown;
		await runWorkflowAndAwait(id, async (_event, step) => {
			let failed: () => void = () => {};
			const afterFailure = new Promise<void>((resolve) => {
				failed = resolve;
			});
			await Promise.all([
				step
					.do("non-cloneable result", async () => () => 42)
					.catch(() => failed()),
				step
					.do(
						"parallel step",
						{ retries: { limit: 1, delay: 0 } },
						async () => {
							attempts++;
							await afterFailure;
							if (fail) {
								throw new Error("parallel step failed");
							}
							return "ok";
						}
					)
					.catch((error) => {
						parallelError = error;
					}),
			]);
		});

		expect(attempts).toBe(1);
		expect(String(parallelError)).toContain("not serialisable");

		const engine = env.ENGINE.get(env.ENGINE.idFromName(id));
		const { logs } = await engine.readLogs();
		expect(
			logs
				.filter((log) => log.target === "parallel step-1")
				.map((log) => log.event)
		).toEqual([InstanceEvent.STEP_START, InstanceEvent.ATTEMPT_START]);
		expect(
			logs.filter((log) => log.event === InstanceEvent.WORKFLOW_FAILURE)
		).toHaveLength(1);
	}
);

it("stops waiting for a running parallel step once another step's result can't be stored", async ({
	expect,
}) => {
	const id = crypto.randomUUID();
	let parallelError: unknown;
	let finalized = false;
	await runWorkflowAndAwait(id, async (_event, step) => {
		try {
			await Promise.allSettled([
				step.do("non-cloneable result", async () => () => 42),
				step
					.do("never finishes", async () => {
						await new Promise<never>(() => {});
					})
					.catch((error) => {
						parallelError = error;
					}),
			]);
		} finally {
			finalized = true;
		}
	});

	expect(String(parallelError)).toContain("not serialisable");
	expect(finalized).toBe(true);
});

it("logs no attempt failure when another step's result can't be stored during a delay function", async ({
	expect,
}) => {
	const id = crypto.randomUUID();
	let parallelError: unknown;
	await runWorkflowAndAwait(id, async (_event, step) => {
		// The parallel step fails first; its delay function waits for the
		// other step to fail the instance.
		let delayStarted: () => void = () => {};
		const inDelay = new Promise<void>((resolve) => {
			delayStarted = resolve;
		});
		let failed: () => void = () => {};
		const afterFailure = new Promise<void>((resolve) => {
			failed = resolve;
		});
		await Promise.all([
			step
				.do("non-cloneable result", async () => {
					await inDelay;
					return () => 42;
				})
				.catch(() => failed()),
			step
				.do(
					"parallel step",
					{
						retries: {
							limit: 1,
							delay: async () => {
								delayStarted();
								await afterFailure;
								return 0;
							},
						},
					},
					async () => {
						throw new Error("parallel step failed");
					}
				)
				.catch((error) => {
					parallelError = error;
				}),
		]);
	});

	expect(String(parallelError)).toContain("not serialisable");

	const engine = env.ENGINE.get(env.ENGINE.idFromName(id));
	const { logs } = await engine.readLogs();
	expect(
		logs
			.filter((log) => log.target === "parallel step-1")
			.map((log) => log.event)
	).toEqual([InstanceEvent.STEP_START, InstanceEvent.ATTEMPT_START]);
});

it("keeps the instance errored when a pause was requested while its step ran", async ({
	expect,
}) => {
	// Flags, not promises: run() executes in another request context.
	const id = crypto.randomUUID();
	const state = { started: false, mayFinish: false, settled: false };
	const engine = await runWorkflow(id, async (_event, step) => {
		try {
			await step.do("non-cloneable result", async () => {
				state.started = true;
				while (!state.mayFinish) {
					await scheduler.wait(1);
				}
				return () => 42;
			});
		} finally {
			state.settled = true;
		}
	});

	await vi.waitUntil(() => state.started, { timeout: 5000 });
	await runInDurableObject(engine, async (instance) => {
		await instance.changeInstanceStatus("pause");
	});
	state.mayFinish = true;
	await vi.waitUntil(() => state.settled, { timeout: 5000 });

	expect(await env.ENGINE.get(env.ENGINE.idFromName(id)).getStatus()).toBe(
		InstanceStatus.Errored
	);
});

it.for(["sleep", "waitForEvent"] as const)(
	"ends a pending %s once another step's result can't be stored",
	async (kind, { expect }) => {
		const id = crypto.randomUUID();
		let waitError: unknown;
		await runWorkflowAndAwait(id, async (_event, step) => {
			const wait =
				kind === "sleep"
					? step.sleep("long wait", "1 hour")
					: step.waitForEvent("long wait", {
							type: "never-sent",
							timeout: "1 hour",
						});
			await Promise.allSettled([
				step.do("non-cloneable result", async () => () => 42),
				wait.catch((error) => {
					waitError = error;
				}),
			]);
		});

		expect(String(waitError)).toContain("not serialisable");

		const engine = env.ENGINE.get(env.ENGINE.idFromName(id));
		const { logs } = await engine.readLogs();
		const events = logs.map((log) => log.event);
		expect(events).not.toContain(InstanceEvent.SLEEP_COMPLETE);
		expect(events).not.toContain(InstanceEvent.WAIT_COMPLETE);
		expect(events).not.toContain(InstanceEvent.WAIT_TIMED_OUT);
	}
);

it("preserves data from class instances with prototype methods", async ({
	expect,
}) => {
	class Result {
		value = 42;
		method(): number {
			return this.value;
		}
	}
	const stub = env.ENGINE.get(env.ENGINE.idFromName(crypto.randomUUID()));
	await runInDurableObject(stub, async (_engine, state) => {
		const value = new Result();
		// Both the old storage path and structuredClone ignore prototype methods.
		await state.storage.put("result", { value: normalizeForStorage(value) });
		expect(await state.storage.get("result")).toEqual({ value: { value: 42 } });
		expect(structuredClone(value)).toEqual({ value: 42 });
	});
});

it.for(["object", "stream", "reject", "cancel-reject"] as const)(
	"cleans up a late callback after a timeout: %s",
	async (kind, { expect }) => {
		const lateCleanup = vi.fn();
		const originalCancel = ReadableStream.prototype.cancel;
		const cancel = vi.spyOn(ReadableStream.prototype, "cancel");
		if (kind === "cancel-reject") {
			cancel.mockImplementation(async function (this: ReadableStream, reason) {
				await originalCancel.call(this, reason);
				throw new Error("late stream cancellation failed");
			});
		}
		const winningDispose = vi.fn();
		const winningCancel = vi.fn();
		const attempts: number[] = [];
		const lateResult = Promise.withResolvers<void>();
		let lateSettled = false;
		let cleanupSeenByRetry = false;
		let result: unknown;
		await runWorkflowAndAwait(crypto.randomUUID(), async (_event, step) => {
			const value = await step.do<
				{ attempt: number } | ReadableStream<Uint8Array>
			>(
				"late callback result",
				{
					timeout: "1 second",
					retries: { limit: 1, delay: 1, backoff: "constant" },
				},
				async (ctx) => {
					attempts.push(ctx.attempt);
					if (ctx.attempt === 1) {
						// Only the retry can release this callback: cleanup must not
						// delay the retry until the abandoned callback finishes.
						await lateResult.promise;
						lateSettled = true;
						if (kind === "reject") {
							throw new Error("late callback failed");
						}
						if (kind === "object") {
							return { attempt: 1, [Symbol.dispose]: lateCleanup };
						}
						// Observe cancellation on the receiving stream. Workerd does
						// not reliably notify the source's cancel hook over RPC.
						return new ReadableStream<Uint8Array>();
					}
					lateResult.resolve();
					cleanupSeenByRetry = await vi
						.waitUntil(
							() =>
								kind === "reject"
									? lateSettled
									: kind === "object"
										? lateCleanup.mock.calls.length === 1
										: cancel.mock.settledResults.length === 1,
							{ timeout: 500 }
						)
						.then(
							() => true,
							() => false
						);
					if (kind === "stream" || kind === "cancel-reject") {
						return new ReadableStream<Uint8Array>({
							start(controller) {
								controller.enqueue(new TextEncoder().encode("retry succeeded"));
								controller.close();
							},
							cancel: winningCancel,
						});
					}
					return { attempt: 2, [Symbol.dispose]: winningDispose };
				}
			);
			result =
				value instanceof ReadableStream
					? await new Response(value).text()
					: value;
		});

		expect(attempts).toEqual([1, 2]);
		expect(lateSettled).toBe(true);
		expect(cleanupSeenByRetry).toBe(true);
		if (kind === "stream" || kind === "cancel-reject") {
			expect(result).toBe("retry succeeded");
			expect(winningCancel).not.toHaveBeenCalled();
		} else {
			expect(result).toEqual({ attempt: 2 });
			await vi.waitFor(() => expect(winningDispose).toHaveBeenCalledOnce());
		}
		if (kind === "object") {
			expect(lateCleanup).toHaveBeenCalledOnce();
		}
		if (kind === "stream" || kind === "cancel-reject") {
			expect(cancel).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					name: "WorkflowTimeoutError",
				})
			);
			expect(cancel.mock.settledResults[0]?.type).toBe(
				kind === "stream" ? "fulfilled" : "rejected"
			);
		} else {
			expect(cancel).not.toHaveBeenCalled();
		}
	}
);

it("cleans up a late callback that lands after its step has finished", async ({
	expect,
}) => {
	const lateCleanup = vi.fn();
	const attempts: number[] = [];
	const lateResult = Promise.withResolvers<void>();
	let cleanupSeenByLaterStep = false;

	await runWorkflowAndAwait(crypto.randomUUID(), async (_event, step) => {
		// workers-types rejects symbol keys in RPC results, but workerd disposes
		// results that define `Symbol.dispose`.
		await step.do<{ attempt: number }>(
			"late callback result",
			{
				timeout: "1 second",
				retries: { limit: 1, delay: 1, backoff: "constant" },
			},
			async (ctx) => {
				attempts.push(ctx.attempt);
				if (ctx.attempt === 1) {
					// Held open past the retry, so the abandoned callback's cleanup is
					// left running from the engine with no step awaiting it.
					await lateResult.promise;
					return { attempt: 1, [Symbol.dispose]: lateCleanup };
				}
				return { attempt: 2 };
			}
		);

		// The engine keeps the abandoned cleanup alive across the step boundary:
		// releasing the first callback here still disposes its result.
		await step.do("later step", async () => {
			lateResult.resolve();
			cleanupSeenByLaterStep = await vi
				.waitUntil(() => lateCleanup.mock.calls.length === 1, { timeout: 500 })
				.then(
					() => true,
					() => false
				);
		});
	});

	expect(attempts).toEqual([1, 2]);
	expect(cleanupSeenByLaterStep).toBe(true);
	expect(lateCleanup).toHaveBeenCalledOnce();
});
