import { describe, test } from "vitest";
import { logConsoleMessage } from "../../dev/inspect";
import { handleStructuredLogs } from "../../dev/miniflare";
import { escapeTerminalControls } from "../../utils/escape-terminal-controls";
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

	test("keeps the colour codes of runtime-formatted logs as colours", ({
		expect,
	}) => {
		const message =
			"{ status: \u001b[32m'completed'\u001b[39m, n: \u001b[33m20\u001b[39m }";
		expect(escapeTerminalControls(message, { preserveSgr: true })).toBe(
			`${message}\u001b[0m`
		);
	});

	test("escapes background colours, which could hide text, when keeping colours", ({
		expect,
	}) => {
		const escaped = escapeTerminalControls(
			"a \u001b[30;40mhidden\u001b[0m \u001b[32mgreen\u001b[39m",
			{
				preserveSgr: true,
			}
		);

		expect(escaped).toContain("a \\u001b[30;40mhidden");
		expect(escaped).toContain("\u001b[32mgreen\u001b[39m");
	});

	test("escapes reverse video, which could hide text, when keeping colours", ({
		expect,
	}) => {
		const escaped = escapeTerminalControls(
			"a \u001b[30;7mhidden\u001b[0m \u001b[32mgreen\u001b[39m",
			{
				preserveSgr: true,
			}
		);

		expect(escaped).toContain("a \\u001b[30;7mhidden");
		expect(escaped).toContain("\u001b[32mgreen\u001b[39m");
	});

	test("escapes styles that can hide log text, even when keeping colours", ({
		expect,
	}) => {
		const escaped = escapeTerminalControls(
			"a \u001b[8mhidden\u001b[0m \u001b[31mred\u001b[39m \u001b[2J \u001b[38;5;1mx",
			{ preserveSgr: true }
		);

		expect(escaped).toContain("a \\u001b[8mhidden");
		expect(escaped).toContain("\\u001b[2J");
		expect(escaped).toContain("\\u001b[38;5;1mx");
		expect(escaped).toContain("\u001b[31mred\u001b[39m");
		expect(escaped.endsWith("\u001b[0m")).toBe(true);
	});
});
