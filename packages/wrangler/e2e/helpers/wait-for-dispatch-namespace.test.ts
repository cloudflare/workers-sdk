import { APIError } from "@cloudflare/workers-utils";
import { beforeEach, it, vi } from "vitest";
import { fetchResult } from "../../src/cfetch";
import { waitForDispatchNamespace } from "./wait-for-dispatch-namespace";

vi.mock(import("../../src/cfetch"), () => ({
	fetchResult: vi.fn(),
}));

const fetchResultMock = vi.mocked(fetchResult);

beforeEach(() => {
	fetchResultMock.mockReset();
});

it("waits for deploy's script lookup to see the namespace before a script exists", async ({
	expect,
}) => {
	fetchResultMock
		.mockRejectedValueOnce(apiError(100119))
		.mockRejectedValueOnce(apiError(10092));

	await waitForDispatchNamespace("account", "namespace", "script");

	expect(fetchResultMock).toHaveBeenCalledTimes(2);
	expect(fetchResultMock).toHaveBeenLastCalledWith(
		{},
		"/accounts/account/workers/dispatch/namespaces/namespace/scripts/script",
		{},
		undefined,
		expect.any(AbortSignal)
	);
});

it("allows the script lookup to succeed immediately", async ({ expect }) => {
	fetchResultMock.mockResolvedValueOnce({ id: "script" });

	await waitForDispatchNamespace("account", "namespace", "script");

	expect(fetchResultMock).toHaveBeenCalledTimes(1);
});

it("surfaces API errors unrelated to namespace propagation", async ({
	expect,
}) => {
	const error = apiError(10000);
	fetchResultMock.mockRejectedValueOnce(error);

	await expect(
		waitForDispatchNamespace("account", "namespace", "script")
	).rejects.toBe(error);
	expect(fetchResultMock).toHaveBeenCalledTimes(1);
});

function apiError(code: number) {
	return Object.assign(
		new APIError({ text: "Script lookup failed", telemetryMessage: false }),
		{ code }
	);
}
