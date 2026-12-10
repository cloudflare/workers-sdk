import { defineConfig, defineContainer, defineWorker } from "../definition";

// An invalid input makes TypeScript infer the helpers' constraint, which can be
// a promise, so each call is marked as deliberately not awaited.

// @ts-expect-error An async factory's Worker requires `compatibilityDate`.
void defineConfig(async () => ({ worker: { name: "worker" } }));

// @ts-expect-error A factory's promise is checked like an async factory's.
void defineConfig(() => Promise.resolve({ worker: { name: "worker" } }));

// @ts-expect-error Every branch of an async factory is checked.
void defineConfig(async (ctx) =>
	ctx.isPreview ? { worker: { name: "worker" } } : {}
);

// @ts-expect-error An async factory checks property types.
void defineConfig(async () => ({
	worker: { name: 1, compatibilityDate: "2026-11-28" },
}));

// @ts-expect-error A factory rejects values that share no properties with an
// all-optional config, such as `true` for `logs`.
void defineConfig(() => ({
	worker: {
		name: "worker",
		compatibilityDate: "2026-11-28",
		observability: { logs: true },
	},
}));

// @ts-expect-error A promise input is checked.
void defineConfig(Promise.resolve({ worker: { name: "worker" } }));

void defineConfig({
	// @ts-expect-error A nested async factory is checked.
	worker: async () => ({ name: "worker" }),
});

// @ts-expect-error `defineWorker` checks async factories.
void defineWorker(async () => ({ name: "worker" }));

// @ts-expect-error `defineContainer` checks async factories.
void defineContainer(async () => ({ name: "container" }));

// Valid factories are still accepted.
defineConfig(async (ctx) => ({
	worker: { name: ctx.mode ?? "worker", compatibilityDate: "2026-11-28" },
}));
defineConfig(() =>
	Promise.resolve({
		worker: { name: "worker", compatibilityDate: "2026-11-28" },
	})
);
void defineConfig(
	Promise.resolve({
		worker: { name: "worker", compatibilityDate: "2026-11-28" },
	})
);
