import { APIError } from "@cloudflare/workers-utils";
import { it, vi } from "vitest";
import { waitForDispatchNamespace } from "./wait-for-dispatch-namespace";
import type { fetchResult } from "../../src/cfetch";

it("waits for deploy's script lookup to see the namespace before a script exists", async ({
	expect,
}) => {
	const scriptLookup = vi
		.fn<typeof fetchResult>()
		.mockRejectedValueOnce(apiError(100119))
		.mockRejectedValueOnce(apiError(10092));

	await waitForDispatchNamespace(
		"account",
		"namespace",
		"script",
		scriptLookup
	);

	expect(scriptLookup).toHaveBeenCalledTimes(2);
	expect(scriptLookup).toHaveBeenLastCalledWith(
		{},
		"/accounts/account/workers/dispatch/namespaces/namespace/scripts/script",
		{},
		undefined,
		expect.any(AbortSignal)
	);
});

it("allows the script lookup to succeed immediately", async ({ expect }) => {
	const scriptLookup = vi
		.fn<typeof fetchResult>()
		.mockResolvedValueOnce({ id: "script" });

	await waitForDispatchNamespace(
		"account",
		"namespace",
		"script",
		scriptLookup
	);

	expect(scriptLookup).toHaveBeenCalledTimes(1);
});

it("surfaces API errors unrelated to namespace propagation", async ({
	expect,
}) => {
	const error = apiError(10000);
	const scriptLookup = vi.fn<typeof fetchResult>().mockRejectedValueOnce(error);

	await expect(
		waitForDispatchNamespace("account", "namespace", "script", scriptLookup)
	).rejects.toBe(error);
	expect(scriptLookup).toHaveBeenCalledTimes(1);
});

function apiError(code: number) {
	return Object.assign(
		new APIError({ text: "Script lookup failed", telemetryMessage: false }),
		{ code }
	);
}
