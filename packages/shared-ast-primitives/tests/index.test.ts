import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as recast from "recast";
import parser from "recast/parsers/babel";
import { describe, test } from "vitest";
import {
	mergeObjectProperties,
	parseFile,
	parseJs,
	parseTs,
	transformFile,
} from "../src/index";

const svelteConfigWithSpread = `import adapter from "@sveltejs/adapter-auto";

const config = {
	kit: {
		adapter: adapter(),
		typescript: {
			config: (config) => ({
				...config,
				include: [...config.include, "../drizzle.config.ts"]
			})
		}
	}
};

export default config;
`;

describe("Svelte configuration parsing", () => {
	test.for([
		["JavaScript", parseJs],
		["TypeScript", parseTs],
	] as const)(
		"preserves a %s configuration containing object spread",
		([, parse], { expect }) => {
			expect(
				recast.print(parse(svelteConfigWithSpread), { lineTerminator: "\n" })
					.code
			).toBe(svelteConfigWithSpread);
		}
	);
});

describe("parseFile", () => {
	test.for([
		["jsx", "const app = new App();"],
		["tsx", "const app: App = new App();"],
	] as const)(
		"parses JSX in a .%s file",
		([extension, declaration], { expect }) => {
			const file = join(
				mkdtempSync(join(tmpdir(), "parse-file-")),
				`index.${extension}`
			);
			writeFileSync(
				file,
				`${declaration}\napp.get(() => <h1>Hello</h1>);\nexport default app;\n`
			);

			expect(parseFile(file)?.body.at(-1)?.type).toBe(
				"ExportDefaultDeclaration"
			);
		}
	);
});

describe("transformFile", () => {
	test.for(["\n", "\r\n"])(
		"keeps the file's %j line endings and final newline",
		(eol, { expect }) => {
			const file = join(mkdtempSync(join(tmpdir(), "transform-file-")), "a.ts");
			const source = `const config = {};${eol}export default config;${eol}`;
			writeFileSync(file, source);

			expect(transformFile(file, {})).toBe(source);
		}
	);
});

describe("mergeObjectProperties", () => {
	const tests = [
		{
			testName: "merges simple objects",
			sourcePropertiesObject: {
				propA: "_A_",
			},
			newPropertiesObject: {
				propB: "_B_",
			},
			expectedPropertiesObject: {
				propA: "_A_",
				propB: "_B_",
			},
		},
		{
			testName: "overrides existing non-object properties",
			sourcePropertiesObject: {
				__Prop0: true,
				propA: "_A_",
				propB: false,
				propC: 123,
			},
			newPropertiesObject: {
				propA: "_a_",
				propB: true,
				propC: 456,
			},
			expectedPropertiesObject: {
				__Prop0: true,
				propA: "_a_",
				propB: true,
				propC: 456,
			},
		},
		{
			testName: "deep merges object properties",
			sourcePropertiesObject: {
				propA: {
					propAA: "a",
					propAB: "b",
					propAC: {
						propAA: {
							propAAA: "this is quite nested 1",
							propAAC: {
								propAAAA: "this is even more nested",
							},
						},
					},
				},
			},
			newPropertiesObject: {
				propA: {
					propAB: "B",
					propAC: {
						propAA: {
							propAAB: "this is quite nested 2",
							propAAC: {
								propAAAA: "this is even more nested 1",
								propAAAB: "this is even more nested 2",
							},
						},
					},
				},
			},
			expectedPropertiesObject: {
				propA: {
					propAA: "a",
					propAB: "B",
					propAC: {
						propAA: {
							propAAA: "this is quite nested 1",
							propAAC: {
								propAAAA: "this is even more nested 1",
								propAAAB: "this is even more nested 2",
							},
							propAAB: "this is quite nested 2",
						},
					},
				},
			},
		},
		{
			testName: "concatenates array properties, preserving existing entries",
			sourcePropertiesObject: {
				modules: ["@nuxt/ui", "@nuxt/eslint"],
			},
			newPropertiesObject: {
				modules: ["nitro-cloudflare-dev"],
			},
			expectedPropertiesObject: {
				modules: ["@nuxt/ui", "@nuxt/eslint", "nitro-cloudflare-dev"],
			},
		},
		{
			testName: "de-duplicates string entries when concatenating arrays",
			sourcePropertiesObject: {
				modules: ["a"],
			},
			newPropertiesObject: {
				modules: ["a", "b"],
			},
			expectedPropertiesObject: {
				modules: ["a", "b"],
			},
		},
		{
			testName: "merges array and object properties in the same call",
			sourcePropertiesObject: {
				modules: ["@nuxt/ui", "@nuxt/eslint"],
			},
			newPropertiesObject: {
				modules: ["nitro-cloudflare-dev"],
				nitro: { preset: "cloudflare_module" },
			},
			expectedPropertiesObject: {
				modules: ["@nuxt/ui", "@nuxt/eslint", "nitro-cloudflare-dev"],
				nitro: { preset: "cloudflare_module" },
			},
		},
	] satisfies {
		testName: string;
		sourcePropertiesObject: Record<string, unknown>;
		newPropertiesObject: Record<string, unknown>;
		expectedPropertiesObject: Record<string, unknown>;
	}[];

	tests.forEach(({ testName, ...testObjects }) =>
		test(`${testName}`, ({ expect }) => {
			const {
				sourcePropertiesObject,
				newPropertiesObject,
				expectedPropertiesObject,
			} = testObjects;
			const sourceObj = createObjectExpression(sourcePropertiesObject);
			const newProperties = createObjectExpression(newPropertiesObject)
				.properties as recast.types.namedTypes.ObjectProperty[];
			const expectedObj = createObjectExpression(expectedPropertiesObject);

			mergeObjectProperties(sourceObj, newProperties);

			expect(recast.prettyPrint(sourceObj, { parser }).code).toEqual(
				recast.prettyPrint(expectedObj, { parser }).code
			);
		})
	);
});

const createObjectExpression = (
	sourceObj: Record<string, unknown>
): recast.types.namedTypes.ObjectExpression => {
	return (
		(
			recast.parse(
				`const obj = {${Object.entries(sourceObj)
					.map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
					.join(",\n")}}`,
				{ parser }
			).program.body[0] as recast.types.namedTypes.VariableDeclaration
		).declarations[0] as recast.types.namedTypes.VariableDeclarator
	).init as recast.types.namedTypes.ObjectExpression;
};

describe("mergeObjectProperties with values that aren't literals", () => {
	test("spreads a variable or a call to keep its settings", ({ expect }) => {
		const sourceObj = parseObject(`{ vite, modules: getModules() }`);

		mergeObjectProperties(
			sourceObj,
			parseObject(
				`{ vite: { plugins: [cloudflare()] }, modules: ["nitro-cloudflare-dev"] }`
			).properties as recast.types.namedTypes.ObjectProperty[]
		);

		expect(recast.print(sourceObj).code).toMatchInlineSnapshot(`
			"{ vite: {
			  ...vite,
			  plugins: [...(vite?.plugins ?? []), cloudflare()]
			}, modules: [...getModules(), "nitro-cloudflare-dev"] }"
		`);
	});

	test("wraps a conditional value in parentheses to read its settings", ({
		expect,
	}) => {
		const sourceObj = parseObject(`{ vite: isDev ? devConfig : prodConfig }`);

		mergeObjectProperties(
			sourceObj,
			parseObject(`{ vite: { plugins: [cloudflare()] } }`)
				.properties as recast.types.namedTypes.ObjectProperty[]
		);

		expect(recast.print(sourceObj).code).toMatchInlineSnapshot(`
			"{ vite: {
			  ...(isDev ? devConfig : prodConfig),
			  plugins: [...((isDev ? devConfig : prodConfig)?.plugins ?? []), cloudflare()]
			} }"
		`);
	});

	test("spreads nested settings, including under keys that aren't identifiers", ({
		expect,
	}) => {
		const sourceObj = parseObject(`{ vite: viteConfig }`);

		mergeObjectProperties(
			sourceObj,
			parseObject(
				`{ vite: { "build": { rollupOptions: { external: ["node:fs"] } } } }`
			).properties as recast.types.namedTypes.ObjectProperty[]
		);

		expect(recast.print(sourceObj).code).toMatchInlineSnapshot(`
			"{ vite: {
			  ...viteConfig,

			  "build": {
			    ...viteConfig?.["build"],

			    rollupOptions: {
			      ...viteConfig?.["build"]?.rollupOptions,
			      external: [...(viteConfig?.["build"]?.rollupOptions?.external ?? []), "node:fs"]
			    }
			  }
			} }"
		`);
	});
});

function parseObject(code: string): recast.types.namedTypes.ObjectExpression {
	const declaration = parseTs(`const obj = ${code};`).program
		.body[0] as recast.types.namedTypes.VariableDeclaration;
	return (
		declaration.declarations[0] as recast.types.namedTypes.VariableDeclarator
	).init as recast.types.namedTypes.ObjectExpression;
}
