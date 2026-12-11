import { bindings } from "../bindings";
import { defineConfig, defineContainer, defineWorker } from "../definition";
import { exports as workerExports } from "../exports";
import { triggers } from "../triggers";
import type { Json } from "../utils";

const worker = { name: "worker", compatibilityDate: "2026-11-27" } as const;

defineConfig({
	worker,
	// @ts-expect-error Unknown top-level properties are rejected.
	unknownTopLevel: true,
});

defineConfig({
	worker: {
		...worker,
		// @ts-expect-error Unknown Worker properties are rejected.
		unknownWorkerField: true,
	},
});

defineConfig({
	worker: {
		...worker,
		observability: {
			logs: {
				enabled: true,
				// @ts-expect-error Unknown nested properties are rejected.
				unknownLogsField: true,
			},
		},
	},
});

defineConfig({
	worker: {
		...worker,
		env: {
			MESSAGE: {
				type: "text",
				value: "hello",
				// @ts-expect-error Unknown properties in `env` entries are rejected.
				unknownBindingField: true,
			},
		},
	},
});

// Unsafe bindings accept any top-level property, but their `dev` options are
// still checked.
defineConfig({
	worker: {
		...worker,
		env: {
			SERVICE: {
				type: "unsafe:service",
				anyField: { nested: true },
				dev: {
					plugin: {
						package: "pkg",
						name: "echo",
						// @ts-expect-error Unknown properties in a declared field of an open record are rejected.
						unknownPluginField: true,
					},
				},
			},
		},
	},
});
defineWorker({
	...worker,
	env: {
		SERVICE: {
			type: "unsafe:service",
			anyField: { nested: true },
			dev: {
				plugin: { package: "pkg", name: "echo" },
				// @ts-expect-error Unknown properties in a declared field of an open record are rejected.
				unknownDevField: true,
			},
		},
	},
});

defineConfig({
	worker: {
		...worker,
		exports: {
			Counter: {
				type: "durable-object",
				storage: "sqlite",
				// @ts-expect-error Unknown properties in `exports` entries are rejected.
				unknownExportField: true,
			},
		},
	},
});

defineConfig({
	worker: {
		...worker,
		triggers: [
			{
				type: "scheduled",
				schedule: "* * * * *",
				// @ts-expect-error Unknown properties in array elements are rejected.
				unknownTriggerField: true,
			},
		],
	},
});

defineConfig({
	containers: [
		{
			name: "container",
			image: {
				dockerfile: "./Dockerfile",
				// @ts-expect-error Unknown properties in union members are rejected.
				unknownImageField: true,
			},
		},
	],
});

defineWorker({
	...worker,
	// @ts-expect-error `defineWorker` rejects unknown properties.
	unknownWorkerField: true,
});

defineContainer({
	name: "container",
	image: { dockerfile: "./Dockerfile" },
	// @ts-expect-error `defineContainer` rejects unknown properties.
	unknownContainerField: true,
});

// @ts-expect-error Factories reject unknown properties in their result.
defineConfig(() => ({
	worker: { ...worker, unknownWorkerField: true },
}));

// @ts-expect-error Async factories reject unknown properties in their result.
defineConfig(async () => ({
	worker: { ...worker, unknownWorkerField: true },
}));

// The type error makes the result fall back to `ConfigInput`, which may be a promise.
void defineConfig({
	// @ts-expect-error Nested factories reject unknown properties in their result.
	worker: (ctx) => ({
		...worker,
		name: ctx.mode ?? worker.name,
		unknownWorkerField: true,
	}),
});

// Open records, `unknown` values, and helper results are not restricted.
const entrypoint = { default: { fetch: () => new Response() }, extra: 1 };
defineConfig({
	worker: {
		...worker,
		entrypoint,
		access: { dev: { aud: "aud", identity: { anyField: { nested: true } } } },
		unsafe: { metadata: { anyField: { nested: true } } },
		env: {
			AI: bindings.ai(),
			KV: bindings.kv<"key">({ id: "kv" }),
			QUEUE: bindings.queue<{ body: string }>({ name: "queue" }),
			JSON: bindings.json({ anyField: { nested: true } }),
			DISABLED: false,
		},
		exports: {
			Counter: workerExports.durableObject({ storage: "sqlite" }),
		},
		triggers: [triggers.scheduled({ schedule: "* * * * *" })],
	},
	containers: [
		{
			name: "container",
			image: { dockerfile: "./Dockerfile", buildVars: { ANY_VAR: "value" } },
			unsafe: { anyField: { nested: true } },
		},
	],
});

// Properties from different members of a union are rejected, as in the schema.
defineConfig({
	containers: [
		{
			name: "container",
			image: {
				dockerfile: "./Dockerfile",
				// @ts-expect-error `reference` belongs to the other image source.
				reference: "registry.example.com/image",
			},
		},
	],
});

// Branches can use different members of a union. TypeScript adds the keys of
// each branch to the others as `?: undefined`, which are not unknown properties.
declare const isPreview: boolean;
defineContainer({
	name: "container",
	image: isPreview
		? { dockerfile: "./Dockerfile" }
		: { reference: "registry.example.com/image" },
});
defineContainer((ctx) => ({
	name: "container",
	image: ctx.isPreview
		? { dockerfile: "./Dockerfile" }
		: { reference: "registry.example.com/image" },
}));
defineContainer(async (ctx) => ({
	name: "container",
	image: ctx.isPreview
		? { dockerfile: "./Dockerfile" }
		: { reference: "registry.example.com/image" },
}));
defineWorker({
	...worker,
	env: {
		CONFIG: isPreview
			? { type: "text", value: "preview" }
			: { type: "kv", id: "production" },
	},
	exports: {
		Entrypoint: isPreview
			? { type: "worker", cache: { enabled: true } }
			: { type: "durable-object", storage: "sqlite" },
	},
});
defineWorker((ctx) => ({
	...worker,
	env: {
		CONFIG: ctx.isPreview
			? { type: "text", value: "preview" }
			: { type: "kv", id: "production" },
	},
}));

defineContainer({
	name: "container",
	image: {
		dockerfile: "./Dockerfile",
		// @ts-expect-error A key with an explicit `undefined` value is still unknown.
		reference: undefined,
	},
});
defineContainer({
	name: "container",
	// @ts-expect-error A branch's unknown properties are still rejected. As with
	// other type errors in a ternary, the error is reported at the ternary.
	image: isPreview
		? {
				dockerfile: "./Dockerfile",
				unknownImageField: true,
			}
		: { reference: "registry.example.com/image" },
});

// Checking unknown properties does not hide other errors in factories. The
// errors make the results fall back to `ConfigInput`, which may be a promise.
// @ts-expect-error A factory's Worker still requires `compatibilityDate`.
void defineConfig(() => ({ worker: { name: "worker" } }));
// @ts-expect-error A factory's Worker still checks property types.
void defineConfig(() => ({ worker: { ...worker, name: 1 } }));

// Values typed with the declared helper results, including the recursive
// `Json` type, are accepted without exceeding the instantiation depth.
type BindingResults = {
	[K in keyof typeof bindings]: ReturnType<(typeof bindings)[K]>;
};
type ExportResults = {
	[K in keyof typeof workerExports]: ReturnType<(typeof workerExports)[K]>;
};
declare const bindingResults: BindingResults;
declare const exportResults: ExportResults;
declare const triggerResults: ReturnType<
	(typeof triggers)[keyof typeof triggers]
>[];
declare const json: Json;
defineConfig({
	worker: {
		...worker,
		env: { ...bindingResults, JSON_VALUE: bindings.json(json) },
		exports: exportResults,
		triggers: triggerResults,
	},
});
defineWorker({
	...worker,
	env: {
		// @ts-expect-error Declared values are checked for unknown properties too.
		D1: {} as ReturnType<typeof bindings.d1> & { unknownBindingField: true },
	},
});
