/**
 * `@cloudflare/test-server/vitest`: record what every test's Workers do.
 *
 * @example
 * ```ts
 * // vitest.config.ts
 * import { trackUsage } from "@cloudflare/test-server/vitest";
 * import { defineConfig } from "vitest/config";
 *
 * export default defineConfig({ plugins: [trackUsage()] });
 * ```
 *
 * Every test server in the project then tracks usage (unless it sets
 * `trackUsage: false`), each test counts from zero, and its usage is in its
 * result's `meta.usage`. After the run, the usage of each test is printed and
 * written to `.cloudflare/test-usage.json`.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { styleText } from "node:util";
import type { GetUsageOptions, TestServerUsage } from "./test-server";
import type { Plugin } from "vitest/config";
import type { Reporter, TestModule, Vitest } from "vitest/node";

declare module "vitest" {
	interface TaskMeta {
		/** What the test's Workers did, per Worker and meter. */
		usage?: TestServerUsage;
	}
	interface ProvidedContext {
		"@cloudflare/test-server/usage": GetUsageOptions;
	}
}

export const USAGE_REPORT_VERSION = 1;

export interface TrackUsageOptions extends GetUsageOptions {
	/**
	 * Where to write every test's usage after a run, relative to the Vitest
	 * root, or `false` not to write it. Defaults to
	 * `.cloudflare/test-usage.json`.
	 */
	outputFile?: string | false;
}

/** `.cloudflare/test-usage.json`: every test's usage in one run. */
export interface TestUsageReport {
	version: typeof USAGE_REPORT_VERSION;
	tests: TestUsage[];
}

export interface TestUsage {
	/** The test file, relative to the Vitest root. */
	file: string;
	/** The test's name, with the names of the suites around it. */
	name: string;
	state: "passed" | "failed" | "skipped" | "pending";
	usage: TestServerUsage;
}

const SETUP_FILE = fileURLToPath(
	new URL(
		// `.ts` when this runs from source, `.mjs` when it runs built
		`./vitest-setup${path.extname(fileURLToPath(import.meta.url))}`,
		import.meta.url
	)
);

/** Reporters already added, so a plugin used by several projects reports once. */
const reporting = new WeakSet<Vitest>();

/**
 * A Vitest plugin that tracks the usage of every test server in the project
 * and records each test's usage in its result.
 *
 * @param options How long to wait for usage to settle after each test, and
 * where to write the usage of the run.
 */
export function trackUsage(options: TrackUsageOptions = {}): Plugin {
	const { outputFile = ".cloudflare/test-usage.json", ...settle } = options;
	return {
		name: "@cloudflare/test-server:track-usage",
		config: () => ({
			test: {
				setupFiles: [SETUP_FILE],
				provide: { "@cloudflare/test-server/usage": settle },
			},
		}),
		configureVitest({ vitest }) {
			if (!reporting.has(vitest)) {
				reporting.add(vitest);
				// First, so the usage is printed before Vitest's summary.
				vitest.config.reporters.unshift(new UsageReporter(outputFile));
			}
		},
	};
}

/** Prints and writes the usage of every test that had some. */
class UsageReporter implements Reporter {
	#vitest: Vitest | undefined;

	constructor(readonly outputFile: string | false) {}

	onInit(vitest: Vitest): void {
		this.#vitest = vitest;
	}

	async onTestRunEnd(testModules: ReadonlyArray<TestModule>): Promise<void> {
		const vitest = this.#vitest;
		if (vitest === undefined) {
			return;
		}
		const root = vitest.config.root;
		const tests: TestUsage[] = [];
		for (const testModule of testModules) {
			for (const testCase of testModule.children.allTests()) {
				const usage = testCase.meta().usage;
				if (usage !== undefined) {
					tests.push({
						file: path.relative(root, testModule.moduleId),
						name: testCase.fullName,
						state: testCase.result().state,
						usage,
					});
				}
			}
		}
		const output = vitest.logger.outputStream;
		const style: TextStyle = (format, text) =>
			styleText(format, text, { stream: output });
		const file =
			this.outputFile === false
				? undefined
				: path.resolve(root, this.outputFile);
		// Logged before anything is awaited, so it comes before the summary.
		if (tests.length > 0) {
			vitest.logger.log(formatTestUsage(tests, style));
			if (file !== undefined) {
				vitest.logger.log(
					style(
						"dim",
						` Usage of ${tests.length} test${tests.length === 1 ? "" : "s"} written to ${path.relative(process.cwd(), file)}\n`
					)
				);
			}
		}
		// Written even when no test counted usage, so the file never describes
		// an earlier run.
		if (file !== undefined) {
			const report: TestUsageReport = { version: USAGE_REPORT_VERSION, tests };
			await mkdir(path.dirname(file), { recursive: true });
			await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
		}
	}
}

/** Styles text for the terminal, or returns it as is. */
export type TextStyle = (
	format: Parameters<typeof styleText>[0],
	text: string
) => string;

const plain: TextStyle = (_format, text) => text;

const STATE_MARKS: Record<TestUsage["state"], [string, TextStyleFormat]> = {
	passed: ["✓", "green"],
	failed: ["×", "red"],
	skipped: ["↓", "yellow"],
	pending: ["…", "yellow"],
};

type TextStyleFormat = Parameters<TextStyle>[0];

/**
 * The usage of each test, as a table with one row per Worker and meter.
 * A meter's name is its product and operation, such as `kv.get`; a Worker
 * or product is named only on its first row.
 *
 * @param tests Tests with their usage.
 * @param style Styles the text; plain by default.
 */
export function formatTestUsage(
	tests: TestUsage[],
	style: TextStyle = plain
): string {
	const lines = ["", style("bold", " Usage"), ""];
	for (const test of tests) {
		const [mark, color] = STATE_MARKS[test.state];
		lines.push(
			` ${style(color, mark)} ${style("dim", `${test.file} >`)} ${style("bold", test.name)}`
		);
		const rows = usageRows(test.usage);
		if (rows.length === 0) {
			lines.push(style("dim", "     no usage"), "");
			continue;
		}
		const header: UsageRow = {
			worker: "Worker",
			product: "Product",
			operation: "Operation",
			count: "Count",
		};
		const width = (column: keyof UsageRow) =>
			Math.max(...[header, ...rows].map((row) => row[column].length));
		const worker = width("worker");
		const product = width("product");
		const operation = width("operation");
		const count = width("count");
		const cells = (row: UsageRow, workerStyle: TextStyleFormat) =>
			[
				style(workerStyle, row.worker.padEnd(worker)),
				row.product.padEnd(product),
				row.operation.padEnd(operation),
				row.count.padStart(count),
			].join("  ");
		lines.push(`     ${style("dim", cells(header, "dim"))}`);
		for (const row of rows) {
			lines.push(`     ${cells(row, "bold")}`);
		}
		lines.push("");
	}
	return lines.join("\n");
}

/** One row of a test's usage table, with each cell as printed. */
interface UsageRow {
	worker: string;
	product: string;
	operation: string;
	count: string;
}

function usageRows(usage: TestServerUsage): UsageRow[] {
	const rows: UsageRow[] = [];
	const workers = Object.entries(usage).sort(([a], [b]) => a.localeCompare(b));
	for (const [worker, meters] of workers) {
		let previousProduct: string | undefined;
		const counts = Object.entries(meters).sort(([a], [b]) =>
			a.localeCompare(b)
		);
		for (const [index, [meter, quantity]] of counts.entries()) {
			const dot = meter.indexOf(".");
			const product = dot === -1 ? meter : meter.slice(0, dot);
			const operation = dot === -1 ? "" : meter.slice(dot + 1);
			rows.push({
				worker: index === 0 ? worker : "",
				product: product === previousProduct ? "" : product,
				operation,
				count: formatQuantity(quantity),
			});
			previousProduct = product;
		}
	}
	return rows;
}

function formatQuantity(value: number): string {
	return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
