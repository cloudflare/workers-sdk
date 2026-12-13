import { afterEach, beforeEach, describe, test, vi } from "vitest";
import { spinner } from "../interactive";

const logUpdate = vi.hoisted(() =>
	Object.assign(vi.fn(), { clear: vi.fn(), done: vi.fn() })
);

vi.mock("log-update", () => ({ createLogUpdate: () => logUpdate }));

describe("spinner", () => {
	const isTTY = [process.stdin.isTTY, process.stdout.isTTY] as const;

	beforeEach(() => {
		vi.useFakeTimers();
		process.stdin.isTTY = true;
		process.stdout.isTTY = true;
	});

	afterEach(() => {
		vi.useRealTimers();
		[process.stdin.isTTY, process.stdout.isTTY] = isTTY;
		logUpdate.mockClear();
		logUpdate.clear.mockClear();
		logUpdate.done.mockClear();
	});

	test.for([undefined, "done"])(
		"shows the cursor again when stopped with message %s",
		(message, { expect }) => {
			const s = spinner();
			s.start("Loading");
			vi.advanceTimersByTime(500);
			s.stop(message);
			expect(logUpdate.done).toHaveBeenCalledOnce();
		}
	);
});
