import { resolveConfig } from "vite";
import { test } from "vitest";
import { applyWorkerOptimizerMainFields } from "../cloudflare-environment";
import { isRolldown } from "../utils";
import type { UserConfig } from "vite";

async function getOptimizerMainFields(
	environmentConfig: NonNullable<UserConfig["environments"]>[string]
) {
	const config = await resolveConfig(
		{
			configFile: false,
			logLevel: "silent",
			environments: { worker: environmentConfig },
		},
		"serve"
	);
	applyWorkerOptimizerMainFields(config, ["worker"]);

	const optimizeDeps = config.environments.worker?.optimizeDeps;
	return isRolldown
		? optimizeDeps?.rolldownOptions?.resolve?.mainFields
		: // eslint-disable-next-line @typescript-eslint/no-deprecated -- Vite 6 and 7 only
			optimizeDeps?.esbuildOptions?.mainFields;
}

test("defaults the optimizer's mainFields to the environment's, with main last", async ({
	expect,
}) => {
	expect(await getOptimizerMainFields({})).toEqual([
		"module",
		"jsnext:main",
		"jsnext",
		"main",
	]);
});

test("follows the environment's resolve.mainFields and adds main only if it is missing", async ({
	expect,
}) => {
	expect(
		await getOptimizerMainFields({
			resolve: { mainFields: ["main", "module"] },
		})
	).toEqual(["main", "module"]);
	expect(
		await getOptimizerMainFields({ resolve: { mainFields: ["custom"] } })
	).toEqual(["custom", "main"]);
});

test("keeps mainFields set for the optimizer, including an empty list", async ({
	expect,
}) => {
	const optimizeDeps = (mainFields: string[]): UserConfig["optimizeDeps"] =>
		isRolldown
			? { rolldownOptions: { resolve: { mainFields } } }
			: // eslint-disable-next-line @typescript-eslint/no-deprecated -- Vite 6 and 7 only
				{ esbuildOptions: { mainFields } };

	expect(
		await getOptimizerMainFields({ optimizeDeps: optimizeDeps(["browser"]) })
	).toEqual(["browser"]);
	expect(
		await getOptimizerMainFields({ optimizeDeps: optimizeDeps([]) })
	).toEqual([]);
});
