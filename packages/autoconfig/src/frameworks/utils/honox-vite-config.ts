import assert from "node:assert";
import { parseTs, transformFile } from "@cloudflare/shared-ast-primitives";
import * as recast from "recast";
import { AutoConfigFrameworkConfigurationError } from "../../errors";
import {
	extractConfigObject,
	getStaticPropertyName,
	isDeferredCloudflarePlugin,
} from "./vite-config";
import type { types } from "recast";

const b = recast.types.builders;
const t = recast.types.namedTypes;

/**
 * Dependencies of a HonoX app that Vite only discovers once it renders a page. Optimizing them
 * ahead of time stops the dev server's first start from reloading in the middle of loading the
 * app, which fails.
 */
const SSR_OPTIMIZE_DEPS = [
	"hono",
	"hono/jsx-renderer",
	"hono/jsx/jsx-dev-runtime",
	"hono/jsx/signal",
	"honox/factory",
	"honox/vite/components",
];

/**
 * Where HonoX's server bundle looks for the manifest of its client build, and so where the
 * client build writes its files.
 */
const CLIENT_BUILD_DIRECTORY = "dist";

const CLOUDFLARE_PLUGIN_COMMENT =
	" HonoX's client build runs on its own, without the Cloudflare plugin.";

type Property = types.namedTypes.Property | types.namedTypes.ObjectProperty;

function unsupported(message: string, telemetryMessage: string) {
	return new AutoConfigFrameworkConfigurationError(
		`cf can't set up this HonoX project automatically yet: ${message}`,
		{ telemetryMessage }
	);
}

function isProperty(node: unknown, name: string): node is Property {
	return (
		(t.Property.check(node) || t.ObjectProperty.check(node)) &&
		getStaticPropertyName(node) === name
	);
}

function withComment<T extends types.namedTypes.Node>(
	node: T,
	text: string
): T {
	node.comments = [b.commentLine(text, true, false)];
	return node;
}

function getImportedNames(
	program: types.namedTypes.Program,
	source: string,
	imported: "default" | string
): Set<string> {
	const names = new Set<string>();
	for (const statement of program.body) {
		if (
			!t.ImportDeclaration.check(statement) ||
			statement.source.value !== source ||
			statement.importKind === "type"
		) {
			continue;
		}
		for (const specifier of statement.specifiers ?? []) {
			if (
				specifier.local &&
				(imported === "default"
					? t.ImportDefaultSpecifier.check(specifier)
					: t.ImportSpecifier.check(specifier) &&
						specifier.imported.name === imported)
			) {
				names.add(String(specifier.local.name));
			}
		}
	}
	return names;
}

/**
 * Collects the local names of the plugins from Hono's own Vite packages, which the Cloudflare
 * plugin replaces.
 */
function getLegacyPluginNames(program: types.namedTypes.Program): Set<string> {
	const names = new Set<string>();
	for (const source of [
		"@hono/vite-dev-server",
		"@hono/vite-build",
		...program.body.flatMap((statement) =>
			t.ImportDeclaration.check(statement) &&
			String(statement.source.value).startsWith("@hono/vite-build/")
				? [String(statement.source.value)]
				: []
		),
	]) {
		for (const name of getImportedNames(program, source, "default")) {
			names.add(name);
		}
	}
	return names;
}

/**
 * Finds the `defineConfig()` call that a Vite config exports.
 */
function findExportedConfigCall(
	program: types.namedTypes.Program
): types.namedTypes.CallExpression | undefined {
	const names = getImportedNames(program, "vite", "defineConfig");
	const exported = program.body.find((statement) =>
		t.ExportDefaultDeclaration.check(statement)
	);
	let expression = exported?.declaration;
	while (
		t.TSAsExpression.check(expression) ||
		t.TSSatisfiesExpression.check(expression)
	) {
		expression = expression.expression;
	}
	// Setting up the Cloudflare plugin only recognizes a call that isn't renamed
	return t.CallExpression.check(expression) &&
		t.Identifier.check(expression.callee) &&
		expression.callee.name === "defineConfig" &&
		names.has("defineConfig")
		? expression
		: undefined;
}

/**
 * Collects the names that the program uses, other than as the names of properties.
 */
function collectNames(program: types.namedTypes.Program): Set<string> {
	const names = new Set<string>();
	recast.visit(program, {
		visitIdentifier(path) {
			const parent = path.parent?.node;
			const isPropertyName =
				((t.Property.check(parent) || t.ObjectProperty.check(parent)) &&
					parent.key === path.node &&
					!parent.computed &&
					!parent.shorthand) ||
				(t.MemberExpression.check(parent) &&
					parent.property === path.node &&
					!parent.computed);
			if (!isPropertyName) {
				names.add(path.node.name);
			}
			this.traverse(path);
		},
	});
	return names;
}

/**
 * Picks a name for a binding that the config doesn't use yet, such as `mode`.
 *
 * @param option The option the binding is for
 * @param names The names that the config uses, to which the picked name is added
 * @returns The option's name, or else a variation of it that is unused
 */
function pickName(option: string, names: Set<string>): string {
	const base = `vite${option[0].toUpperCase()}${option.slice(1)}`;
	let name = option;
	for (let suffix = 2; names.has(name); suffix++) {
		name = suffix === 2 ? base : `${base}${suffix}`;
	}
	names.add(name);
	return name;
}

/** Counts the `return` statements of a function, leaving out those of the functions inside it. */
function countReturns(
	callback:
		| types.namedTypes.ArrowFunctionExpression
		| types.namedTypes.FunctionExpression
): number {
	let returns = 0;
	recast.visit(callback.body, {
		visitFunction() {
			return false;
		},
		visitReturnStatement() {
			returns++;
			return false;
		},
	});
	return returns;
}

/**
 * Makes sure that a config callback destructures an option, such as `mode`, from its argument.
 *
 * @param pattern The destructuring pattern of the callback's argument
 * @param option The option's name
 * @param names The names that the config uses
 * @returns The name that the callback gives the option
 */
function bindOption(
	pattern: types.namedTypes.ObjectPattern,
	option: string,
	names: Set<string>
): string {
	for (const property of pattern.properties) {
		if (isProperty(property, option)) {
			if (!t.Identifier.check(property.value)) {
				throw unsupported(
					`its Vite config gives \`${option}\` a default value or a nested pattern.`,
					"autoconfig honox vite config option pattern"
				);
			}
			return property.value.name;
		}
	}
	const name = pickName(option, names);
	const property = b.objectProperty(b.identifier(option), b.identifier(name));
	property.shorthand = name === option;
	pattern.properties.unshift(property);
	return name;
}

/**
 * Makes a Vite config a callback that is given Vite's `command` and `mode`, leaving a callback
 * that already takes them as it is.
 *
 * @param call The `defineConfig()` call
 * @param names The names that the config uses
 * @returns The local names of the `command` and `mode` options, and the config object
 */
function giveConfigCommandAndMode(
	call: types.namedTypes.CallExpression,
	names: Set<string>
): {
	command: string;
	mode: string;
	config: types.namedTypes.ObjectExpression;
} {
	const [argument] = call.arguments;
	if (t.ObjectExpression.check(argument)) {
		const command = pickName("command", names);
		const mode = pickName("mode", names);
		const binding = (option: string, name: string) =>
			name === option ? option : `${option}: ${name}`;
		// Parsed, so that the new callback keeps its formatting when it is printed
		const callback = parseTs(
			`({ ${binding("command", command)}, ${binding("mode", mode)} }) => ({});`
		).program.body[0];
		assert(
			t.ExpressionStatement.check(callback) &&
				t.ArrowFunctionExpression.check(callback.expression)
		);
		callback.expression.body = argument;
		call.arguments[0] = callback.expression;
		return { command, mode, config: argument };
	}

	if (
		t.ArrowFunctionExpression.check(argument) ||
		t.FunctionExpression.check(argument)
	) {
		if (countReturns(argument) > 1) {
			throw unsupported(
				"its Vite config callback has more than one `return`.",
				"autoconfig honox vite config returns"
			);
		}
		const config = extractConfigObject(argument);
		const [parameter] = argument.params;
		if (
			config &&
			(parameter === undefined || t.ObjectPattern.check(parameter))
		) {
			const pattern = parameter ?? b.objectPattern([]);
			const command = bindOption(pattern, "command", names);
			const mode = bindOption(pattern, "mode", names);
			if (parameter === undefined) {
				argument.params.push(pattern);
			}
			return { command, mode, config };
		}
	}

	throw unsupported(
		"its Vite config isn't an object, or a function that returns one and takes Vite's options as an object.",
		"autoconfig honox vite config unsupported"
	);
}

/**
 * Parses the properties of an object, written as source code, which keep their formatting and
 * comments when they are printed in a config.
 */
function parseProperties(source: string): Property[] {
	const [declaration] = parseTs(`const config = {\n${source}\n};`).program.body;
	assert(t.VariableDeclaration.check(declaration));
	const init = declaration.declarations[0];
	assert(
		t.VariableDeclarator.check(init) && t.ObjectExpression.check(init.init)
	);
	return init.init.properties as Property[];
}

/** Adds properties, written as source code, to a config object in front of its `plugins`. */
function addProperties(
	config: types.namedTypes.ObjectExpression,
	source: string
) {
	const index = config.properties.findIndex((existing) =>
		isProperty(existing, "plugins")
	);
	config.properties.splice(
		index === -1 ? config.properties.length : index,
		0,
		...parseProperties(source)
	);
}

/**
 * Configures a HonoX app's Vite config for the Cloudflare plugin, as far as the plugin doesn't
 * do on its own:
 *
 * - HonoX's own dev server is turned off, since the Cloudflare plugin runs the app.
 * - The Cloudflare plugin is left out of the client build (`vite build --mode client`), whose
 *   options HonoX sets for a build with a single environment. That build writes to `dist`,
 *   where the server bundle looks for its manifest, and the Worker's build deploys the
 *   directory as its assets.
 * - The first start of the dev server optimizes the app's dependencies ahead of time.
 *
 * `transformViteConfig()` adds the Cloudflare plugin to the config first. The config needs to
 * be a `defineConfig()` call whose options are given inline.
 *
 * @param filePath The Vite config file
 * @returns The configured file, and the `entry` that the project gives HonoX, if it does
 * @throws {AutoConfigFrameworkConfigurationError} If the config is one that isn't supported
 */
export function renderHonoXViteConfig(filePath: string): {
	code: string | null;
	entry: string | undefined;
} {
	let entry: string | undefined;

	const code = transformFile(filePath, {
		visitProgram(path) {
			const program = path.node;
			const honoxNames = getImportedNames(program, "honox/vite", "default");
			if (honoxNames.size === 0) {
				throw unsupported(
					"its Vite config doesn't import the plugin from `honox/vite`.",
					"autoconfig honox vite plugin missing"
				);
			}
			if (
				[
					...getImportedNames(program, "@cloudflare/vite-plugin", "cloudflare"),
				].some((name) => name !== "cloudflare")
			) {
				throw unsupported(
					"its Vite config imports `cloudflare` from `@cloudflare/vite-plugin` under another name.",
					"autoconfig honox cloudflare plugin renamed"
				);
			}
			const call = findExportedConfigCall(program);
			if (!call) {
				throw unsupported(
					"its Vite config doesn't export a `defineConfig()` call.",
					"autoconfig honox vite config unsupported"
				);
			}

			const { command, mode, config } = giveConfigCommandAndMode(
				call,
				collectNames(program)
			);

			const pluginsProperty = config.properties.find((property) =>
				isProperty(property, "plugins")
			);
			if (
				!isProperty(pluginsProperty, "plugins") ||
				!t.ArrayExpression.check(pluginsProperty.value)
			) {
				throw unsupported(
					"its Vite config has no inline `plugins` array.",
					"autoconfig honox vite plugins unsupported"
				);
			}
			if (
				config.properties.some((property) => isProperty(property, "publicDir"))
			) {
				throw unsupported(
					"its Vite config sets `publicDir`.",
					"autoconfig honox vite public directory unsupported"
				);
			}

			addProperties(
				config,
				`// HonoX builds its client files with \`vite build --mode client\` into \`${CLIENT_BUILD_DIRECTORY}\`,
// where its server bundle reads their manifest. Serving \`${CLIENT_BUILD_DIRECTORY}\` as the
// public directory deploys them as the Worker's assets.
publicDir: ${command} === "build" && ${mode} !== "client" ? "${CLIENT_BUILD_DIRECTORY}" : "public",`
			);

			if (
				!config.properties.some((property) =>
					isProperty(property, "environments")
				)
			) {
				addProperties(
					config,
					`// Optimizing these dependencies up front keeps the first dev server start from reloading.
environments: {
	ssr: {
		optimizeDeps: {
			include: ${JSON.stringify(SSR_OPTIMIZE_DEPS)},
		},
	},
},`
				);
			}

			const legacyPluginNames = getLegacyPluginNames(program);
			let foundHonoXPlugin = false;
			const configurePlugins = (
				plugins: types.namedTypes.ArrayExpression
			): void => {
				plugins.elements = plugins.elements.flatMap(
					(element): (typeof element)[] => {
						if (t.ArrayExpression.check(element)) {
							configurePlugins(element);
							return [element];
						}
						// The setup of the Cloudflare plugin only removes these from the top level
						if (
							t.CallExpression.check(element) &&
							t.Identifier.check(element.callee) &&
							legacyPluginNames.has(element.callee.name)
						) {
							return [];
						}
						if (
							t.CallExpression.check(element) &&
							t.Identifier.check(element.callee) &&
							honoxNames.has(element.callee.name)
						) {
							foundHonoXPlugin = true;
							configureHonoXPlugin(element, (value) => {
								entry = value;
							});
							return [element];
						}
						if (
							isDeferredCloudflarePlugin(element) ||
							(t.CallExpression.check(element) &&
								t.Identifier.check(element.callee) &&
								element.callee.name === "cloudflare")
						) {
							return [
								withComment(
									b.logicalExpression(
										"&&",
										b.binaryExpression(
											"!==",
											b.identifier(mode),
											b.stringLiteral("client")
										),
										element as types.namedTypes.CallExpression
									),
									CLOUDFLARE_PLUGIN_COMMENT
								),
							];
						}
						return [element];
					}
				);
			};
			configurePlugins(pluginsProperty.value);
			if (!foundHonoXPlugin) {
				throw unsupported(
					"its Vite config doesn't call the `honox()` plugin in its `plugins` array.",
					"autoconfig honox plugin call missing"
				);
			}

			removeUnusedDevServerImports(program);
			return false;
		},
	});

	return { code, entry };
}

/** Turns off the dev server of HonoX's plugin, reading the `entry` it was given. */
function configureHonoXPlugin(
	call: types.namedTypes.CallExpression,
	onEntry: (entry: string) => void
) {
	const [options] = call.arguments;
	if (options !== undefined && !t.ObjectExpression.check(options)) {
		throw unsupported(
			"its Vite config doesn't give the `honox()` plugin its options inline.",
			"autoconfig honox plugin options unsupported"
		);
	}

	const [devServer] = parseProperties(
		`// The Cloudflare plugin runs the app, so HonoX's own dev server handles no requests.
devServer: { exclude: [/.*/] },`
	);
	if (!options) {
		call.arguments.push(b.objectExpression([devServer]));
		return;
	}

	const entry = options.properties.find((property) =>
		isProperty(property, "entry")
	);
	if (isProperty(entry, "entry")) {
		if (
			(t.StringLiteral.check(entry.value) || t.Literal.check(entry.value)) &&
			typeof entry.value.value === "string"
		) {
			onEntry(entry.value.value);
		} else {
			throw unsupported(
				"its Vite config doesn't give the `entry` of the `honox()` plugin as a string.",
				"autoconfig honox entry unsupported"
			);
		}
	}

	// Last, so that no spread of other options overrides it
	options.properties = options.properties.filter(
		(property) => !isProperty(property, "devServer")
	);
	options.properties.push(devServer);
}

/**
 * Removes the imports of Hono's own Vite plugins and of HonoX's dev server adapters, which the
 * config no longer uses once the dev server is turned off.
 */
function removeUnusedDevServerImports(program: types.namedTypes.Program) {
	const used = new Set<string>();
	recast.visit(program, {
		visitIdentifier(path) {
			const parent = path.parentPath.node;
			if (
				!t.ImportSpecifier.check(parent) &&
				!t.ImportDefaultSpecifier.check(parent) &&
				!t.ImportNamespaceSpecifier.check(parent)
			) {
				used.add(path.node.name);
			}
			this.traverse(path);
		},
	});
	program.body = program.body.filter((statement) => {
		if (
			!t.ImportDeclaration.check(statement) ||
			!/^@hono\/vite-(?:dev-server|build)(?:\/|$)/.test(
				String(statement.source.value)
			) ||
			!statement.specifiers?.length
		) {
			return true;
		}
		statement.specifiers = statement.specifiers.filter(
			(specifier) =>
				!t.Identifier.check(specifier.local) || used.has(specifier.local.name)
		);
		return statement.specifiers.length > 0;
	});
}
