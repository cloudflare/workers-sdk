import { describe, it } from "vitest";
import {
	getFrameworkClassInstance,
	validateFrameworkTargetSupport,
} from "../../src/frameworks";

const WRANGLER_ONLY_FRAMEWORKS = [
	"analog",
	"qwik",
	"svelte-kit",
	"vike",
	"waku",
] as const;

describe("cf framework configuration support", () => {
	it("only allows Angular setup on cf for a detected static site", ({
		expect,
	}) => {
		const framework = getFrameworkClassInstance("angular", "cf");
		expect(() => validateFrameworkTargetSupport(framework, "cf")).toThrow(
			"cf can only set up Angular projects that build a single client-rendered application with a root index.html and no existing Worker. You can still use Wrangler to develop and deploy this project."
		);
		expect(() =>
			validateFrameworkTargetSupport(framework, "cf", {
				outputDir: "dist/app/browser",
			})
		).not.toThrow();
		expect(() =>
			validateFrameworkTargetSupport(framework, "wrangler")
		).not.toThrow();
	});

	it.for(WRANGLER_ONLY_FRAMEWORKS)(
		"rejects %s projects with Wrangler guidance",
		(id, { expect }) => {
			const framework = getFrameworkClassInstance(id, "cf");

			expect(() => validateFrameworkTargetSupport(framework, "cf")).toThrow(
				`cf does not support ${framework.name} projects yet. You can still use Wrangler to develop and deploy this project.`
			);
			expect(() => validateFrameworkTargetSupport(framework, "cf", {})).toThrow(
				"You can still use Wrangler"
			);
		}
	);

	it.for(WRANGLER_ONLY_FRAMEWORKS)(
		"allows %s projects when targeting Wrangler",
		(id, { expect }) => {
			const framework = getFrameworkClassInstance(id, "wrangler");

			expect(() =>
				validateFrameworkTargetSupport(framework, "wrangler")
			).not.toThrow();
		}
	);

	it.for([
		"astro",
		"next",
		"nuxt",
		"react-router",
		"solid-js",
		"solid-start",
		"static",
		"tanstack-start",
		"vite",
	] as const)("allows %s projects when targeting cf", (id, { expect }) => {
		const framework = getFrameworkClassInstance(id, "cf");

		expect(() => validateFrameworkTargetSupport(framework, "cf")).not.toThrow();
	});
});
