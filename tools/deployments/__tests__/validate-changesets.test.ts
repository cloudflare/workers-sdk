import {
	existsSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import dedent from "ts-dedent";
import { afterEach, beforeEach, describe, it } from "vitest";
import { mockConsoleMethods } from "../../../packages/workers-utils/src/test-helpers/mock";
import {
	checkReleaseFlags,
	findPackages,
	readChangesets,
	validateChangesets,
} from "../validate-changesets";
import type { PackageJSON } from "../validate-changesets";

describe("findPackageNames()", () => {
	it("should return all the private packages which contain deploy scripts", ({
		expect,
	}) => {
		expect(new Set(findPackages().keys())).toEqual(
			new Set([
				"@cloudflare/autoconfig",
				"@cloudflare/build-output-utils",
				"@cloudflare/chrome-devtools-patches",
				"@cloudflare/cli-shared-helpers",
				"@cloudflare/codemods",
				"@cloudflare/config",
				"@cloudflare/containers-shared",
				"@cloudflare/deploy-helpers",
				"@cloudflare/devprod-status-bot",
				"@cloudflare/edge-preview-authenticated-proxy",
				"@cloudflare/lint-config-shared",
				"@cloudflare/format-errors",
				"@cloudflare/kv-asset-handler",
				"@cloudflare/local-explorer-ui",
				"@cloudflare/pages-functions",
				"@cloudflare/pages-shared",
				"@cloudflare/playground-preview-worker",
				"@cloudflare/quick-edit",
				"@cloudflare/runtime-types",
				"@cloudflare/shared-ast-primitives",
				"@cloudflare/test-server",
				"@cloudflare/turbo-r2-archive",
				"@cloudflare/unenv-preset",
				"@cloudflare/vite-plugin",
				"@cloudflare/vitest-plugin",
				"@cloudflare/workers-auth",
				"@cloudflare/workers-editor-shared",
				"@cloudflare/workers-shared",
				"@cloudflare/workers-utils",
				"@cloudflare/workflows-shared",
				"create-cloudflare",
				"miniflare",
				"solarflare-theme",
				"wrangler",
			])
		);
	});
});

describe("readChangesets()", () => {
	let tmpDir: string;

	beforeEach(() => {
		// Use realpath because the temporary path can point to a symlink rather than the actual path.
		tmpDir = realpathSync(mkdtempSync(join(tmpdir(), "tools-tests")));
	});

	afterEach(() => {
		if (existsSync(tmpDir)) {
			// eslint-disable-next-line workers-sdk/no-direct-recursive-rm -- test cleanup
			rmSync(tmpDir, { recursive: true });
		}
	});

	it("should load files from the changeset directory that look like changesets", ({
		expect,
	}) => {
		writeFileSync(resolve(tmpDir, "README.md"), "Some text");
		writeFileSync(resolve(tmpDir, ".hidden.md"), "Some text");
		writeFileSync(resolve(tmpDir, "change-set-one.md"), "Some text");
		writeFileSync(resolve(tmpDir, "change-set-two.md"), "Some text");
		writeFileSync(resolve(tmpDir, "change-set-two.md"), "Some text");
		writeFileSync(resolve(tmpDir, "config.json"), "Some text");

		const changesets = readChangesets(tmpDir);
		expect(changesets).toMatchInlineSnapshot(`
			[
			  {
			    "contents": "Some text",
			    "file": "change-set-one.md",
			  },
			  {
			    "contents": "Some text",
			    "file": "change-set-two.md",
			  },
			]
		`);
	});
});

describe("release flags", () => {
	const std = mockConsoleMethods();
	const empty = { file: "empty.md", contents: "---\n{}\n---\n" };
	const bump = {
		file: "bump.md",
		contents: '---\n"wrangler": patch\n---\nFix.',
	};

	it.for([
		{ changesets: [], pending: false },
		{ changesets: [empty], pending: false },
		{ changesets: [empty, bump], pending: true },
	])(
		"--has-releases reports pending=$pending for $changesets",
		({ changesets, pending }, { expect }) => {
			checkReleaseFlags(changesets, ["--has-releases"]);
			expect(std.out).toBe(`pending=${pending}`);
		}
	);

	it.for([empty, bump])(
		"--require-empty rejects a remaining $file",
		(changeset, { expect }) => {
			expect(() => checkReleaseFlags([changeset], ["--require-empty"])).toThrow(
				"The release candidate still contains pending changesets"
			);
		}
	);

	it("--require-empty accepts a clean candidate without writing outputs", ({
		expect,
	}) => {
		checkReleaseFlags([], ["--require-empty"]);
		expect(std.out).toBe("");
	});

	it("leaves ordinary validation silent when releases are pending", ({
		expect,
	}) => {
		checkReleaseFlags([bump], []);
		expect(std.out).toBe("");
	});
});

describe("validateChangesets()", () => {
	it("should report errors for any invalid changesets", ({ expect }) => {
		const errors = validateChangesets(
			new Map<string, PackageJSON>([
				["package-a", { name: "package-a" }],
				["package-b", { name: "package-b" }],
				["package-c", { name: "package-c" }],
			]),
			[
				{
					file: "valid-one.md",
					contents: dedent`
						---
						"package-a": patch
						---

						refactor: test`,
				},
				{
					file: "valid-two.md",
					contents: dedent`
						---
						"package-b": minor
						---

						feature: test`,
				},
				{
					file: "valid-three.md",
					contents: dedent`
						---
						"package-c": minor
						---

						chore: test`,
				},
				{
					file: "valid-three.md",
					contents: dedent`
						---
						"package-c": minor
						---

						fix: test`,
				},
				{ file: "invalid-frontmatter.md", contents: "" },
				{
					file: "invalid-package.md",
					contents: dedent`
						---
						"package-invalid": minor
						---

						feat: test`,
				},
				{
					file: "invalid-type.md",
					contents: dedent`
						---
						"package-a": foo
						---

						docs: test`,
				},
			]
		);
		expect(errors).toEqual([
			expect.stringContaining("file is empty."),
			'Unknown package name "package-invalid" in changeset at "invalid-package.md".',
			expect.stringContaining("package-a: Invalid change type"),
		]);
		expect(errors[0]).toContain('In changeset at "invalid-frontmatter.md".');
		expect(errors[2]).toContain('In changeset at "invalid-type.md".');
	});

	it("rejects frontmatter attribution but accepts body overrides", ({
		expect,
	}) => {
		const errors = validateChangesets(
			new Map<string, PackageJSON>([["package-a", { name: "package-a" }]]),
			[
				{
					file: "frontmatter-overrides.md",
					contents: dedent`
						---
						"package-a": patch
						_: { pr: 123 }
						---

						Fix release notes`,
				},
				{
					file: "body-overrides.md",
					contents: dedent`
						---
						"package-a": patch
						---

						pr: 123
						author: example

						Fix release notes`,
				},
			]
		);
		expect(errors).toEqual([
			expect.stringContaining(
				'Changeset frontmatter metadata ("_") is not supported by the release workflow at "frontmatter-overrides.md".'
			),
		]);
	});

	it("should allow major bumps for private packages", ({ expect }) => {
		const errors = validateChangesets(
			new Map<string, PackageJSON>([
				["package-b", { name: "package-b", private: true }],
			]),
			[
				{
					file: "major-private.md",
					contents: dedent`
					---
					"package-b": major
					---

					breaking change for private pkg!`,
				},
			]
		);
		expect(errors).toMatchInlineSnapshot(`[]`);
	});

	it("should report errors for disallowed major bumps", ({ expect }) => {
		const errors = validateChangesets(
			new Map<string, PackageJSON>([
				[
					"@cloudflare/runtime-types",
					{ name: "@cloudflare/runtime-types", version: "0.2.0" },
				],
				[
					"miniflare",
					{
						name: "miniflare",
						"workers-sdk": {
							npmPrerelease: { tag: "beta", numbered: false },
						},
					},
				],
				["package-b", { name: "package-b" }],
				["package-c", { name: "package-c" }],
			]),
			[
				{
					file: "major-runtime-types.md",
					contents: dedent`
						---
						"@cloudflare/runtime-types": major
						---

						Release v1`,
				},
				{
					file: "major-one.md",
					contents: dedent`
						---
						"miniflare": major
						---
	  				refactor: test`,
				},
				{
					file: "minor-two.md",
					contents: dedent`
						---
						"package-b": minor
						---

						feature: test`,
				},
				{
					file: "major-three.md",
					contents: dedent`
						---
						"package-c": major
						---

						breaking change!`,
				},
			]
		);
		expect(errors).toMatchInlineSnapshot(`
			[
			  "Major version bumps are not allowed for package "package-c" in changeset at "major-three.md".",
			]
		`);
	});

	it("should report errors for @cloudflare/runtime-types major bumps after v1", ({
		expect,
	}) => {
		const errors = validateChangesets(
			new Map<string, PackageJSON>([
				[
					"@cloudflare/runtime-types",
					{ name: "@cloudflare/runtime-types", version: "1.0.0" },
				],
			]),
			[
				{
					file: "major-runtime-types.md",
					contents: dedent`
						---
						"@cloudflare/runtime-types": major
						---

						Release v2`,
				},
			]
		);
		expect(errors).toEqual([
			'Major version bumps are not allowed for package "@cloudflare/runtime-types" in changeset at "major-runtime-types.md".',
		]);
	});

	it("allows the one-time Create Cloudflare retirement major bump", ({
		expect,
	}) => {
		const contents = dedent`
			---
			"create-cloudflare": major
			---

			Retire the CLI`;
		const errors = validateChangesets(
			new Map([
				["create-cloudflare", { name: "create-cloudflare", version: "2.75.6" }],
			]),
			[
				{ file: "retire-create-cloudflare.md", contents },
				{ file: "another-major.md", contents },
			]
		);
		expect(errors).toEqual([
			'Major version bumps are not allowed for package "create-cloudflare" in changeset at "another-major.md".',
		]);
	});

	it("should allow major bumps that release a prerelease's stable version", ({
		expect,
	}) => {
		const packages: Array<[string, string]> = [
			["release-candidate", "1.0.0-rc.8"],
			["next-major-release-candidate", "2.0.0-rc.10"],
			["miniflare-beta", "5.20261203.0-beta"],
			["patch-prerelease", "1.0.1-rc.0"],
			["stable", "1.0.0"],
		];
		const errors = validateChangesets(
			new Map<string, PackageJSON>(
				packages.map(([name, version]) => [name, { name, version }])
			),
			packages.map(([name]) => ({
				file: `${name}.md`,
				contents: dedent`
					---
					"${name}": major
					---

					Release`,
			}))
		);
		expect(errors).toEqual([
			'Major version bumps are not allowed for package "miniflare-beta" in changeset at "miniflare-beta.md".',
			'Major version bumps are not allowed for package "patch-prerelease" in changeset at "patch-prerelease.md".',
			'Major version bumps are not allowed for package "stable" in changeset at "stable.md".',
		]);
	});

	it("should validate npm prerelease configuration", ({ expect }) => {
		const errors = validateChangesets(
			new Map<string, PackageJSON>([
				[
					"valid-package",
					{
						name: "valid-package",
						"workers-sdk": {
							npmPrerelease: { tag: "beta", numbered: true },
						},
					},
				],
				[
					"invalid-tag",
					{
						name: "invalid-tag",
						"workers-sdk": {
							npmPrerelease: { tag: "beta.1", numbered: false },
						},
					},
				],
				[
					"invalid-numbered",
					{
						name: "invalid-numbered",
						"workers-sdk": {
							npmPrerelease: { tag: "beta" },
						},
					},
				],
				[
					"latest-tag",
					{
						name: "latest-tag",
						"workers-sdk": {
							npmPrerelease: { tag: "latest", numbered: true },
						},
					},
				],
			]),
			[]
		);

		expect(errors).toEqual([
			'Invalid npmPrerelease tag for package "invalid-tag".',
			'Invalid npmPrerelease numbered value for package "invalid-numbered".',
			'Invalid npmPrerelease tag for package "latest-tag".',
		]);
	});
});
