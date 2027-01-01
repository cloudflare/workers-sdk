import { describe, test, vi } from "vitest";
import {
	resolveLocalBindings,
	warnForUndeclaredDevVars,
} from "../../src/config/local-bindings";

describe("resolveLocalBindings", () => {
	const env = {
		SECRET: { type: "secret" as const },
		MISSING: { type: "secret" as const },
		TEXT: { type: "text" as const, value: "configured" },
		HYPERDRIVE: { type: "hyperdrive" as const, id: "hyperdrive-id" },
	};

	function options(
		overrides: Partial<Parameters<typeof resolveLocalBindings>[1]> = {}
	) {
		return {
			workerName: "worker",
			localEnv: {},
			mode: "test",
			logger: { warn: vi.fn() },
			...overrides,
		};
	}

	test("replaces only declared secrets and warns about missing ones", ({
		expect,
	}) => {
		const resolveOptions = options({
			localEnv: {
				SECRET: "local",
				TEXT: "not-used",
				UNDECLARED: "ignored",
				CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE:
					"postgres://localhost/database",
			},
		});

		expect(resolveLocalBindings(env, resolveOptions)).toEqual({
			SECRET: { type: "text", value: "local" },
			TEXT: { type: "text", value: "configured" },
			HYPERDRIVE: {
				type: "hyperdrive",
				id: "hyperdrive-id",
				dev: { connectionString: "postgres://localhost/database" },
			},
		});
		expect(resolveOptions.logger.warn).toHaveBeenCalledWith(
			'Missing required secrets for Worker "worker": MISSING. Add them to one of `.dev.vars.test`, `.dev.vars`, `.env.test.local`, `.env.test`, `.env.local`, or `.env`. Alternatively, set them as environment variables.'
		);
	});

	test("names only the files read in every mode when there is no mode", ({
		expect,
	}) => {
		const resolveOptions = options({ mode: undefined });

		resolveLocalBindings({ MISSING: env.MISSING }, resolveOptions);
		expect(resolveOptions.logger.warn).toHaveBeenCalledWith(
			'Missing required secrets for Worker "worker": MISSING. Add them to one of `.dev.vars`, `.env.local`, or `.env`. Alternatively, set them as environment variables.'
		);
	});

	test("requires a local Hyperdrive connection string", ({ expect }) => {
		expect(() =>
			resolveLocalBindings({ HYPERDRIVE: env.HYPERDRIVE }, options())
		).toThrow(
			'Hyperdrive binding "HYPERDRIVE" must define dev.connectionString for local development.'
		);
		expect(() =>
			resolveLocalBindings(
				{ HYPERDRIVE: { ...env.HYPERDRIVE, dev: { remote: true } } },
				options({ remoteBindings: false })
			)
		).toThrow(
			'Hyperdrive binding "HYPERDRIVE" must define dev.connectionString'
		);
	});

	test("does not require local credentials for remote Hyperdrive", ({
		expect,
	}) => {
		const binding = { ...env.HYPERDRIVE, dev: { remote: true } };
		expect(resolveLocalBindings({ HYPERDRIVE: binding }, options())).toEqual({
			HYPERDRIVE: binding,
		});
	});

	test.for([
		{ remote: undefined, remoteBindings: true },
		{ remote: undefined, remoteBindings: false },
		{ remote: false, remoteBindings: true },
		{ remote: true, remoteBindings: true },
	])(
		"passes Artifacts dev.remote=$remote through with remoteBindings=$remoteBindings",
		({ remote, remoteBindings }, { expect }) => {
			const binding = {
				type: "artifacts" as const,
				namespace: "examples",
				...(remote === undefined ? {} : { dev: { remote } }),
			};
			// Miniflare routes remotely only for `dev.remote: true`, so an omitted
			// `remote` uses the local simulator.
			const resolveOptions = options({ remoteBindings });
			expect(resolveLocalBindings({ REPOS: binding }, resolveOptions)).toEqual({
				REPOS: binding,
			});
			expect(resolveOptions.logger.warn).not.toHaveBeenCalled();
		}
	);
});

describe("warnForUndeclaredDevVars", () => {
	test("warns about keys that no Worker declares as a secret", ({ expect }) => {
		const logger = { warn: vi.fn() };
		warnForUndeclaredDevVars(
			{ SECRET: "a", OTHER_SECRET: "b", TEXT: "c", UNDECLARED: "d" },
			[
				{
					SECRET: { type: "secret" },
					TEXT: { type: "text", value: "configured" },
				},
				{ OTHER_SECRET: { type: "secret" } },
				undefined,
			],
			logger
		);
		expect(logger.warn).toHaveBeenCalledWith(
			"`.dev.vars` contains keys that aren't declared as secrets, so they won't be available on `env`: TEXT, UNDECLARED. Declare them with `bindings.secret()` in the Worker's `env` to use them."
		);
	});

	test("doesn't warn when every key is declared or there's no `.dev.vars`", ({
		expect,
	}) => {
		const logger = { warn: vi.fn() };
		const env = { SECRET: { type: "secret" as const } };
		warnForUndeclaredDevVars({ SECRET: "a" }, [env], logger);
		warnForUndeclaredDevVars(undefined, [env], logger);
		expect(logger.warn).not.toHaveBeenCalled();
	});
});
