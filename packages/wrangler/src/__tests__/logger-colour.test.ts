import { describe, it } from "vitest";
import { Logger, logBuildFailure, logBuildWarnings } from "../logger";
import { mockConsoleMethods } from "./helpers/mock-console";

// The test setup sets `chalk.level = 0`, which is what chalk resolves to when
// the output is not a TTY or when `NO_COLOR` is set.
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\u001b\[/;

describe("logger colour output when colour is disabled", () => {
	const std = mockConsoleMethods();

	it("should not emit ANSI escape codes in error messages", ({ expect }) => {
		const logger = new Logger();
		logger.error("The specified key does not exist.");

		expect(std.err).toContain("[ERROR] The specified key does not exist.");
		expect(std.err).not.toMatch(ANSI_ESCAPE);
	});

	it("should not emit ANSI escape codes in warning messages", ({ expect }) => {
		const logger = new Logger();
		logger.warn("This is a warning.");

		expect(std.warn).toContain("[WARNING] This is a warning.");
		expect(std.warn).not.toMatch(ANSI_ESCAPE);
	});

	it("should not emit ANSI escape codes in build warnings", ({ expect }) => {
		logBuildWarnings([{ text: "A build warning", location: null, notes: [] }]);

		expect(std.warn).toContain("A build warning");
		expect(std.warn).not.toMatch(ANSI_ESCAPE);
	});

	it("should not emit ANSI escape codes in build failures", ({ expect }) => {
		logBuildFailure([{ text: "A build error", location: null, notes: [] }], []);

		expect(std.err).toContain("A build error");
		expect(std.err).not.toMatch(ANSI_ESCAPE);
	});
});
