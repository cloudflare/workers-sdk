import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { normalize } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { it } from "vitest";

const packageRoot = new URL("../", import.meta.url);
const manifest = JSON.parse(
	readFileSync(new URL("package.json", packageRoot), "utf8")
) as { name: string; exports: Record<string, unknown> };

it.for(
	Object.keys(manifest.exports).filter((name) => name !== "./test-helpers")
)("loads the built %s entry in Node.js as ESM", (name, { expect }) => {
	const specifier = manifest.name + name.slice(1);
	const output = execFileSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`const api = await import(${JSON.stringify(specifier)}); console.log(Object.keys(api).length);`,
		],
		{ cwd: packageRoot, encoding: "utf8", timeout: 10_000 }
	);
	expect(Number(output.trim())).toBeGreaterThan(0);
});

it.for([
	{
		name: "Node ESM",
		mode: ts.ModuleKind.ESNext,
		customConditions: [],
		declaration: "index.d.mts",
	},
	{
		name: "Node CommonJS",
		mode: ts.ModuleKind.CommonJS,
		customConditions: [],
		declaration: "index.d.mts",
	},
	{
		name: "browser ESM",
		mode: ts.ModuleKind.ESNext,
		customConditions: ["browser"],
		declaration: "browser.d.mts",
	},
] satisfies {
	name: string;
	mode: ts.ResolutionMode;
	customConditions: string[];
	declaration: string;
}[])("resolves the built declarations for $name", (scenario, { expect }) => {
	const { resolvedModule } = ts.resolveModuleName(
		manifest.name,
		fileURLToPath(new URL("consumer.ts", packageRoot)),
		{
			moduleResolution: ts.ModuleResolutionKind.NodeNext,
			customConditions: scenario.customConditions,
		},
		ts.sys,
		undefined,
		undefined,
		scenario.mode
	);
	expect(normalize(resolvedModule?.resolvedFileName ?? "")).toBe(
		fileURLToPath(new URL(`dist/${scenario.declaration}`, packageRoot))
	);
});

it("preserves function and class names in the built output", ({ expect }) => {
	const output = execFileSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`const api = await import(${JSON.stringify(new URL("dist/index.mjs", packageRoot).href)});
const errors = await import(${JSON.stringify(new URL("dist/errors.mjs", packageRoot).href)});
console.log(JSON.stringify([api.readFileSync.name, api.parseJSON.name, api.UserError.name, errors.FatalError.name]));`,
		],
		{ encoding: "utf8", timeout: 10_000 }
	);
	expect(JSON.parse(output)).toEqual([
		"readFileSync",
		"parseJSON",
		"UserError",
		"FatalError",
	]);
});

it.for([
	manifest.name,
	`${manifest.name}/prometheus-metrics`,
	`${manifest.name}/tail-events`,
	`${manifest.name}/apply-d1-migrations`,
])(
	"loads %s without Node.js builtins",
	(specifier, { expect }) => {
		const output = execFileSync(
			process.execPath,
			[
				"--conditions=browser",
				"--input-type=module",
				"-e",
				`import { isBuiltin, registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, nextResolve) {
	if (isBuiltin(specifier)) throw new Error("Unexpected Node.js builtin: " + specifier);
	return nextResolve(specifier, context);
} });
const api = await import(${JSON.stringify(specifier)});
console.log(Object.keys(api).length);`,
			],
			{ cwd: packageRoot, encoding: "utf8", timeout: 10_000 }
		);
		expect(Number(output.trim())).toBeGreaterThan(0);
	}
);
