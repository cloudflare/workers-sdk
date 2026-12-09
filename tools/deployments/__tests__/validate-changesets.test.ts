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
import {
	findPackages,
	readChangesets,
	validateChangesets,
	validateChangesetSummary,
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
				"@cloudflare/workers-playground",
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

						Refactor the test`,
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

						Tidy the test`,
				},
				{
					file: "valid-three.md",
					contents: dedent`
						---
						"package-c": minor
						---

						Fix the test`,
				},
				{ file: "invalid-frontmatter.md", contents: "" },
				{
					file: "invalid-package.md",
					contents: dedent`
						---
						"package-invalid": minor
						---

						Add the test`,
				},
				{
					file: "invalid-type.md",
					contents: dedent`
						---
						"package-a": foo
						---

						Document the test`,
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
	  				Refactor the test`,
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

describe("validateChangesetSummary()", () => {
	it("should accept a plain title, small headings and JSON examples", ({
		expect,
	}) => {
		const summary = dedent`
			Add \`wrangler d1 export\` for exporting D1 databases

			#### Example

			\`\`\`jsonc
			// wrangler.json
			{ "name": "my-worker" }
			\`\`\`
		`;
		expect(validateChangesetSummary("ok.md", summary)).toEqual([]);
	});

	it("should report a commit type prefix on the title", ({ expect }) => {
		expect(
			validateChangesetSummary(
				"prefix.md",
				"fix(wrangler): handle empty config"
			)
		).toEqual([
			'The title of the changeset at "prefix.md" starts with a commit type prefix. Describe the change in plain words instead.',
		]);
		expect(
			validateChangesetSummary("prefix.md", "feat: add a flag")
		).toHaveLength(1);
		expect(
			validateChangesetSummary(
				"ok.md",
				"Fix: is not how `wrangler dev` logs errors"
			)
		).toEqual([]);
	});

	it("should report h1, h2 and h3 headings outside code blocks", ({
		expect,
	}) => {
		const summary = dedent`
			Add a command

			## Usage

			\`\`\`sh
			# a shell comment is not a heading
			wrangler d1 export
			\`\`\`
		`;
		expect(validateChangesetSummary("heading.md", summary)).toEqual([
			'The changeset at "heading.md" uses an h1, h2, or h3 heading ("## Usage"). The changelog uses h3 for its own sections, so use h4 or smaller.',
		]);
	});

	it("should report indented and underlined headings", ({ expect }) => {
		const summary = [
			"Add a command",
			"",
			"  ## Usage",
			"",
			"Options",
			"=======",
			"",
			"Notes",
			"---",
			"",
			"> ### Quoted",
		].join("\n");
		expect(validateChangesetSummary("headings.md", summary)).toEqual([
			'The changeset at "headings.md" uses an h1, h2, or h3 heading ("## Usage"). The changelog uses h3 for its own sections, so use h4 or smaller.',
			'The changeset at "headings.md" uses an h1, h2, or h3 heading ("Options"). The changelog uses h3 for its own sections, so use h4 or smaller.',
			'The changeset at "headings.md" uses an h1, h2, or h3 heading ("Notes"). The changelog uses h3 for its own sections, so use h4 or smaller.',
			'The changeset at "headings.md" uses an h1, h2, or h3 heading ("### Quoted"). The changelog uses h3 for its own sections, so use h4 or smaller.',
		]);
	});

	it("should accept rules, tables and literal code that only look like headings", ({
		expect,
	}) => {
		const summary = [
			"Add a command",
			"",
			"- A list item",
			"---",
			"",
			"| Flag | Meaning |",
			"| ---- | ------- |",
			"",
			"A paragraph before a rule.",
			"",
			"---",
			"",
			"    # a comment in indented code",
			"",
			"```sh",
			"# a comment in a shell block",
			"    ```",
			"# still inside the shell block",
			"```",
		].join("\n");
		expect(validateChangesetSummary("lookalikes.md", summary)).toEqual([]);
	});

	it("should report Wrangler TOML inside a blockquote or a list item", ({
		expect,
	}) => {
		const summary = [
			"Add a config field",
			"",
			"Set it in your `wrangler.toml`:",
			"",
			"> ```toml",
			'> name = "my-worker"',
			"> ```",
			"",
			"Or in the `wrangler.toml` of another Worker:",
			"",
			"- ```toml",
			'  name = "other-worker"',
			"  ```",
		].join("\n");
		expect(validateChangesetSummary("nested.md", summary)).toEqual([
			'The changeset at "nested.md" shows Wrangler configuration as `wrangler.toml`. Use `wrangler.json` instead.',
			'The changeset at "nested.md" shows Wrangler configuration as `wrangler.toml`. Use `wrangler.json` instead.',
		]);
	});

	it("should accept fence markers shown literally in indented code", ({
		expect,
	}) => {
		const summary = [
			"Document the old format",
			"",
			"A `wrangler.toml` example used to be written as:",
			"",
			"    ```toml",
			'    name = "my-worker"',
			"    ```",
		].join("\n");
		expect(validateChangesetSummary("literal.md", summary)).toEqual([]);
	});

	it("should treat markers inside a code block as literal", ({ expect }) => {
		const summary = [
			"Document the list syntax",
			"",
			"````md",
			"- ````",
			"## Example",
			"> ````",
			"````",
			"",
			"- Run the following:",
			"",
			"      # Set the environment",
			"      wrangler deploy",
			"",
			"A paragraph that ends the list.",
			"",
			"    - ### Example",
			"    > # Quoted",
		].join("\n");
		expect(validateChangesetSummary("literal.md", summary)).toEqual([]);
	});

	it("should end a quoted code block when its quote ends", ({ expect }) => {
		const summary = [
			"Add a command",
			"",
			"> ```sh",
			"> # a comment in a shell block",
			"",
			"## Usage",
			"",
			"> Options",
			"> ---",
		].join("\n");
		expect(validateChangesetSummary("quoted.md", summary)).toEqual([
			'The changeset at "quoted.md" uses an h1, h2, or h3 heading ("## Usage"). The changelog uses h3 for its own sections, so use h4 or smaller.',
			'The changeset at "quoted.md" uses an h1, h2, or h3 heading ("Options"). The changelog uses h3 for its own sections, so use h4 or smaller.',
		]);
	});

	it("should accept a rule after a table without leading pipes", ({
		expect,
	}) => {
		const summary = [
			"Add a flag",
			"",
			"Flag | Meaning",
			"---- | -------",
			"--port | Port to use",
			"---",
		].join("\n");
		expect(validateChangesetSummary("table.md", summary)).toEqual([]);
	});

	it("should report an underlined heading that contains a pipe", ({
		expect,
	}) => {
		const summary = ["Add a flag", "", "Choose `json | text`", "===="].join(
			"\n"
		);
		expect(validateChangesetSummary("pipe.md", summary)).toEqual([
			expect.stringContaining('heading ("Choose `json | text`")'),
		]);
	});

	it("should read a quote opened by a list item", ({ expect }) => {
		const code = [
			"Add a command",
			"",
			"- > ```sh",
			"  > # Run the command",
			"  > ```",
		].join("\n");
		expect(validateChangesetSummary("quoted-item.md", code)).toEqual([]);

		const heading = ["Add a command", "", "- > ## Usage"].join("\n");
		expect(validateChangesetSummary("quoted-item.md", heading)).toEqual([
			expect.stringContaining('heading ("## Usage")'),
		]);
	});

	it("should accept a divider under a quote of a different depth", ({
		expect,
	}) => {
		const summary = [
			"Add a flag",
			"",
			"> The outer note",
			"> > The inner note",
			"> ---",
		].join("\n");
		expect(validateChangesetSummary("depth.md", summary)).toEqual([]);
	});

	it("should accept TOML for another file that only mentions wrangler.toml", ({
		expect,
	}) => {
		const list = [
			"Support Python Workers",
			"",
			"- Existing projects can keep their wrangler.toml.",
			"- Pin the runtime in pyproject.toml:",
			"",
			"  ```toml",
			"  [project]",
			'  requires-python = ">=3.12"',
			"  ```",
		].join("\n");
		expect(validateChangesetSummary("python.md", list)).toEqual([]);

		const comment = [
			"Support Python Workers",
			"",
			"Pin the runtime in pyproject.toml:",
			"",
			"```toml",
			"[project]",
			"# Copy the name from wrangler.toml",
			'name = "worker"',
			"```",
		].join("\n");
		expect(validateChangesetSummary("python.md", comment)).toEqual([]);
	});

	it("should report TOML named as Wrangler configuration anywhere in its introduction", ({
		expect,
	}) => {
		const summary = [
			"Add a config field",
			"",
			"Set it in your `wrangler.toml` file,",
			"next to the other bindings:",
			"",
			"```toml",
			'name = "my-worker"',
			"```",
			"",
			"Example:",
			"",
			"```toml",
			"# wrangler.toml",
			"[[hyperdrive]]",
			"```",
		].join("\n");
		expect(validateChangesetSummary("named.md", summary)).toEqual([
			'The changeset at "named.md" shows Wrangler configuration as `wrangler.toml`. Use `wrangler.json` instead.',
			'The changeset at "named.md" shows Wrangler configuration as `wrangler.toml`. Use `wrangler.json` instead.',
		]);
	});

	it("should report Wrangler configuration shown as TOML", ({ expect }) => {
		const summary = dedent`
			Add a config field

			Set it in your \`wrangler.toml\`:

			\`\`\`toml
			name = "my-worker"
			\`\`\`
		`;
		expect(validateChangesetSummary("toml.md", summary)).toEqual([
			'The changeset at "toml.md" shows Wrangler configuration as `wrangler.toml`. Use `wrangler.json` instead.',
		]);
	});

	it("should accept TOML examples of other files", ({ expect }) => {
		const summary = dedent`
			Add a Python template setting

			The template's \`pyproject.toml\` now pins the runtime:

			\`\`\`toml
			[project]
			requires-python = ">=3.12"
			\`\`\`
		`;
		expect(validateChangesetSummary("python.md", summary)).toEqual([]);
	});
});
