import { abortAllDurableObjects, reset } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, it } from "vitest";
import { waitForEvaluationToStart } from "../src/abort-during-import/evaluation";
import type { AbortDuringImportModule } from "../src/index";
import type { ExpectStatic } from "vitest";

// Regression tests for https://github.com/cloudflare/workers-sdk/issues/16785
//
// Vite's module runner shares an import that is in progress between everyone
// importing the same module. Aborting a Durable Object while it was importing a
// module used to leave that shared import pending forever, so every later
// import of the module hung, from the test and from other Durable Objects.

const importFromTest: Record<
	AbortDuringImportModule,
	() => Promise<{ value: string }>
> = {
	warm: () => import("../src/abort-during-import/warm"),
	cold: () => import("../src/abort-during-import/cold"),
	evaluating: () => import("../src/abort-during-import/evaluating"),
	reset: () => import("../src/abort-during-import/reset"),
	"abort-all": () => import("../src/abort-during-import/abort-all"),
};

// Resolves with "hung" if `promise` hasn't settled after a few seconds, so a
// hanging import fails the test with a clear message instead of a timeout.
function settleOrHang<T>(promise: Promise<T>): Promise<T | "hung"> {
	return Promise.race([
		promise,
		scheduler.wait(5_000).then(() => "hung" as const),
	]);
}

async function expectLaterImportsToSucceed(
	expect: ExpectStatic,
	name: AbortDuringImportModule
) {
	const fromTest = importFromTest[name]().then(({ value }) => value);
	const fromOtherObject = exports.ImporterDO.getByName(
		`other-${name}`
	).importModule(name);
	expect(await settleOrHang(fromTest)).toBe(name);
	expect(await settleOrHang(fromOtherObject)).toBe(name);
}

describe("Durable Object aborted during a dynamic import()", () => {
	it("ctx.abort() during an import of an evaluated module", async ({
		expect,
	}) => {
		expect(
			await exports.ImporterDO.getByName("first").importModule("warm")
		).toBe("warm");
		const victim = exports.ImporterDO.getByName("victim-warm");
		await expect(victim.startImportAndAbort("warm")).rejects.toThrow();
		await expectLaterImportsToSucceed(expect, "warm");
	});

	it("ctx.abort() during the first import of a module", async ({ expect }) => {
		const victim = exports.ImporterDO.getByName("victim-cold");
		await expect(victim.startImportAndAbort("cold")).rejects.toThrow();
		await expectLaterImportsToSucceed(expect, "cold");
	});

	it("ctx.abort() while the module is evaluating", async ({ expect }) => {
		const victim = exports.ImporterDO.getByName("victim-evaluating");
		await expect(
			victim.startImportAndAbortWhileEvaluating("evaluating")
		).rejects.toThrow();
		await expectLaterImportsToSucceed(expect, "evaluating");
	});

	it("reset() while the module is evaluating", async ({ expect }) => {
		await exports.ImporterDO.getByName("victim-reset").startImport("reset");
		await waitForEvaluationToStart("reset");
		await reset();
		await expectLaterImportsToSucceed(expect, "reset");
	});

	it("abortAllDurableObjects() while the module is evaluating", async ({
		expect,
	}) => {
		await exports.ImporterDO.getByName("victim-abort-all").startImport(
			"abort-all"
		);
		await waitForEvaluationToStart("abort-all");
		await abortAllDurableObjects();
		await expectLaterImportsToSucceed(expect, "abort-all");
	});
});
