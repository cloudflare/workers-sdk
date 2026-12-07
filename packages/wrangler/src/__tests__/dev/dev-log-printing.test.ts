import { describe, test } from "vitest";
import { logConsoleMessage } from "../../dev/inspect";
import { handleStructuredLogs } from "../../dev/miniflare";
import { mockConsoleMethods } from "../helpers/mock-console";
import type Protocol from "devtools-protocol";

describe("dev log printing", () => {
	const std = mockConsoleMethods();

	test("escapes inspector strings and object previews while keeping multiline output", ({
		expect,
	}) => {
		logConsoleMessage({
			type: "log",
			executionContextId: 1,
			timestamp: 0,
			args: [
				{ type: "string", value: "café\u0007\n\tmessage" },
				{ type: "number", value: 42 },
				{
					type: "object",
					preview: {
						type: "object",
						description: "Object\u001b",
						overflow: false,
						properties: [
							{ name: "key\r", type: "string", value: "value\u009b" },
						],
					},
				},
			],
		});

		expect(std.out).toContain("café/u0007\n\tmessage 42 Object/u001b");
		expect(std.out).toContain("key/u000d: value/u009b");
	});

	test("escapes inspector table cells", ({ expect }) => {
		const event: Protocol.Runtime.ConsoleAPICalledEvent = {
			type: "table",
			executionContextId: 1,
			timestamp: 0,
			args: [{ type: "string", value: "cell\u0007" }],
		};

		logConsoleMessage(event);

		expect(std.out).toContain("cell/u0007");
	});

	test.for([
		{ level: "warn", output: "warn" },
		{ level: "info", output: "info" },
		{ level: "debug", output: "info" },
		{ level: "error", output: "err" },
		{ level: "log", output: "out" },
	] as const)(
		"escapes structured $level logs",
		({ level, output }, { expect }) => {
			handleStructuredLogs({
				level,
				message: "café\u001b\u007f\u009b\r\nsecond line",
				timestamp: 0,
			});

			expect(std[output]).toContain("café/u001b/u007f/u009b/u000d");
			expect(std[output]).toContain("second line");
		}
	);

	test.for([
		{ level: "info", output: "info" },
		{ level: "error", output: "err" },
		{ level: "log", output: "out" },
	] as const)(
		"does not escape the SGR colour codes of runtime-formatted $level logs",
		({ level, output }, { expect }) => {
			handleStructuredLogs({
				level,
				message:
					"{ status: \u001b[32m'completed'\u001b[39m, n: \u001b[33m20\u001b[39m, x: \u001b[1mnull\u001b[22m }",
				timestamp: 0,
			});

			expect(std[output]).toContain("status:");
			expect(std[output]).toContain("completed");
			expect(std[output]).not.toContain("u001b");
		}
	);
});
