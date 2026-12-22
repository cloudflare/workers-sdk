import { bindings } from "../bindings";
import { defineConfig } from "../definition";
import * as entrypoint from "./fixtures/env-dependent-entrypoint";
import type { InferEnv, UnwrapConfig } from "../inference";

type Equal<T, U> =
	(<V>() => V extends T ? 1 : 2) extends <V>() => V extends U ? 1 : 2
		? true
		: false;
type Assert<T extends true> = T;

const config = defineConfig({
	worker: {
		name: "worker",
		compatibilityDate: "2026-12-11",
		entrypoint,
		env: { MESSAGE: bindings.text("hello") },
	},
});

// Mirrors the `Env` that `generateTypes()` emits for a config's Worker.
export type Env = InferEnv<UnwrapConfig<UnwrapConfig<typeof config>["worker"]>>;

// Checking the config must not read the entrypoint's export types, which
// depend on `Env` and would otherwise collapse to `any` in a circular reference.
export type _EnvDependentEntrypoint = Assert<
	Equal<ReturnType<typeof entrypoint.default.read>, "hello">
>;
