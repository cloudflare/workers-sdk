import { appendFileSync, existsSync, statSync, writeFileSync } from "node:fs";
import { readFileSync } from "@cloudflare/workers-utils";
import { beforeEach, describe, test, vi } from "vitest";
import {
	maybeAppendWranglerToGitIgnore,
	maybeAppendWranglerToGitIgnoreLikeFile,
	PROJECT_ROOT_ASSETS_IGNORE_ENTRIES,
} from "../gitignore";
import type { PathLike } from "node:fs";
import type { Mock } from "vitest";

vi.mock("node:fs");
vi.mock("@cloudflare/workers-utils");
vi.mock("../interactive", () => ({
	spinner: () => ({
		start: vi.fn(),
		stop: vi.fn(),
		update: vi.fn(),
	}),
}));

describe("maybeAppendWranglerToGitIgnoreLikeFile", () => {
	let writeFileSyncMock: Mock;
	let appendFileSyncMock: Mock;

	beforeEach(() => {
		vi.resetAllMocks();

		writeFileSyncMock = vi.mocked(writeFileSync);
		appendFileSyncMock = vi.mocked(appendFileSync);
	});

	test("should append the wrangler section to a standard gitignore file", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
      node_modules
      .vscode`
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "

			# wrangler files
			.wrangler
			.dev.vars*
			!.dev.vars.example
			.env*
			!.env.example
			",
			  ],
			]
		`);
	});

	test("should not touch the file if it already contains all wrangler files", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
      node_modules
      .dev.vars*
			!.dev.vars.example
			.env*
			!.env.example
      .vscode
      .wrangler
    `
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		expect(appendFileSyncMock).not.toHaveBeenCalled();
	});

	test("should not touch the file if it contains all wrangler files (and can cope with comments)", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
      node_modules
      .wrangler # This is for wrangler
      .dev.vars* # this is for wrangler and getPlatformProxy
			!.dev.vars.example # more comments
			.env* # even more
			!.env.example # and a final one
      .vscode
    `
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		expect(appendFileSyncMock).not.toHaveBeenCalled();
	});

	test("should append to the file the missing wrangler files when some are already present (should add the section heading if including .wrangler and some others)", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
      node_modules
      .dev.vars*
      .vscode`
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "

			# wrangler files
			.wrangler
			!.dev.vars.example
			.env*
			!.env.example
			",
			  ],
			]
		`);
	});

	test("should append to the file the missing wrangler files when some are already present (should not add the section heading if .wrangler already exists)", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
      node_modules
			.wrangler
      .dev.vars*
      .vscode`
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "

			!.dev.vars.example
			.env*
			!.env.example
			",
			  ],
			]
		`);
	});

	test("should append to the file the missing wrangler files when some are already present (should not add the section heading if only adding .wrangler)", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
      node_modules
      .dev.vars*
			!.dev.vars.example
			.env*
			!.env.example
      .vscode`
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "

			.wrangler
			",
			  ],
			]
		`);
	});

	test("when it appends to the file it doesn't include an empty line only if there was one already", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
      node_modules
      .dev.vars*
			!.dev.vars.example
			.env*
			!.env.example
      .vscode

    `
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "
			.wrangler
			",
			  ],
			]
		`);
	});

	test("should create the file if it didn't exist already", ({ expect }) => {
		mockIgnoreFile("my-project/.gitignore", "");
		// pretend that the file doesn't exist
		vi.mocked(existsSync).mockImplementation(() => false);

		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		// writeFile wrote the (empty) file
		expect(writeFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "",
			  ],
			]
		`);

		// and the correct lines were then added to it
		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "# wrangler files
			.wrangler
			.dev.vars*
			!.dev.vars.example
			.env*
			!.env.example
			",
			  ],
			]
		`);
	});

	test("should add the wildcard .dev.vars* entry even if a .dev.vars is already included", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
      node_modules
			.dev.vars
      .vscode
			`
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "
			# wrangler files
			.wrangler
			.dev.vars*
			!.dev.vars.example
			.env*
			!.env.example
			",
			  ],
			]
		`);
	});

	test("should not add the .env entries if some form of .env entries are already included", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
			.env
			.env.*
			!.env.example
			`
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "
			# wrangler files
			.wrangler
			.dev.vars*
			!.dev.vars.example
			",
			  ],
			]
		`);
	});

	test("should not add .dev.vars* after an existing .dev.vars, .dev.vars.* and !.dev.vars.example (#17725)", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
			.env
			.env.*
			!.env.example
			.dev.vars
			.dev.vars.*
			!.dev.vars.example
			node_modules
			.wrangler/
			`
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		// Appending `.dev.vars*` after `!.dev.vars.example` would re-ignore the example file
		expect(appendFileSyncMock).not.toHaveBeenCalled();
	});

	test("should keep an existing !.dev.vars.example in effect when appending .dev.vars* (#17725)", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
			.wrangler
			.dev.vars
			!.dev.vars.example
			.env*
			!.env.example
			`
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		expect(appendFileSyncMock.mock.calls).toEqual([
			["my-project/.gitignore", "\n.dev.vars*\n!.dev.vars.example\n"],
		]);
	});

	test("should still add .dev.vars* when a .dev.vars line has trailing text Git treats as part of the pattern", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
			.wrangler
			.dev.vars # local secrets
			.dev.vars.*
			.env*
			!.env.example
			`
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		expect(appendFileSyncMock.mock.calls).toEqual([
			["my-project/.gitignore", "\n.dev.vars*\n!.dev.vars.example\n"],
		]);
	});

	test("should still add .dev.vars* when only .dev.vars and .dev.vars.* are present and requireEnvWildcard is set", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.assetsignore",
			`
			.wrangler
			.dev.vars
			.dev.vars.*
			.env*
			!.env.example
			`
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.assetsignore", {
			requireEnvWildcard: true,
		});

		expect(appendFileSyncMock.mock.calls).toEqual([
			["my-project/.assetsignore", "\n.dev.vars*\n!.dev.vars.example\n"],
		]);
	});

	test("should not add the .wrangler entry if a .wrangler/ is already included", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.gitignore",
			`
      node_modules
      .wrangler/ # This is for wrangler
      .vscode
    `
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.gitignore");

		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "
			.dev.vars*
			!.dev.vars.example
			.env*
			!.env.example
			",
			  ],
			]
		`);
	});

	test("should append additional entries after the wrangler entries", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.assetsignore",
			`
      *.bak
    `
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.assetsignore", {
			additionalEntries: PROJECT_ROOT_ASSETS_IGNORE_ENTRIES,
		});

		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.assetsignore",
			    "
			# wrangler files
			.wrangler
			.dev.vars*
			!.dev.vars.example
			.env*
			!.env.example
			/_worker.js
			/_routes.json
			/functions
			node_modules
			.git
			.DS_Store
			.npmrc
			",
			  ],
			]
		`);
	});

	test("should skip additional entries covered by existing patterns without broadening directory-only entries", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.assetsignore",
			`
      .wrangler
      .dev.vars*
      !.dev.vars.example
      .env*
      !.env.example
      /functions
      .git
      node_modules
      .cloudflare/
    `
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.assetsignore", {
			additionalEntries: [
				"/functions",
				".git",
				".npmrc",
				"node_modules/",
				".cloudflare",
			],
		});

		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.assetsignore",
			    "
			.npmrc
			.cloudflare
			",
			  ],
			]
		`);
	});

	test("preserves a later exception to an existing additional ignore rule", ({
		expect,
	}) => {
		const filePath = "my-project/.gitignore";
		mockIgnoreFile(
			filePath,
			".wrangler\n.dev.vars*\n!.dev.vars.example\n.env*\n!.env.example\nnode_modules\n!/node_modules/\n"
		);
		maybeAppendWranglerToGitIgnoreLikeFile(filePath, {
			additionalEntries: ["node_modules/"],
		});

		expect(appendFileSyncMock).not.toHaveBeenCalled();
	});

	test("should not append an additional entry twice when it is repeated or already queued", ({
		expect,
	}) => {
		mockIgnoreFile("my-project/.assetsignore", "");
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.assetsignore", {
			additionalEntries: [".npmrc", ".npmrc", ".env*"],
		});

		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.assetsignore",
			    "

			# wrangler files
			.wrangler
			.dev.vars*
			!.dev.vars.example
			.env*
			!.env.example
			.npmrc
			",
			  ],
			]
		`);
	});

	test.for([".env", ".env.local", "/.env*"])(
		"should add .env* when only %s is present and requireEnvWildcard is set",
		(existingEnvEntry, { expect }) => {
			mockIgnoreFile(
				"my-project/.assetsignore",
				`
        .wrangler
        .dev.vars*
        !.dev.vars.example
        ${existingEnvEntry}
        !.env.example
      `
			);
			maybeAppendWranglerToGitIgnoreLikeFile("my-project/.assetsignore", {
				requireEnvWildcard: true,
			});

			expect(appendFileSyncMock.mock.calls).toEqual([
				["my-project/.assetsignore", "\n.env*\n"],
			]);
		}
	);

	test("should not add .env* when it is already present and requireEnvWildcard is set", ({
		expect,
	}) => {
		mockIgnoreFile(
			"my-project/.assetsignore",
			`
      .wrangler
      .dev.vars*
      !.dev.vars.example
      .env* # comment
      !.env.example
    `
		);
		maybeAppendWranglerToGitIgnoreLikeFile("my-project/.assetsignore", {
			requireEnvWildcard: true,
		});

		expect(appendFileSyncMock).not.toHaveBeenCalled();
	});

	function mockIgnoreFile(path: string, content: string) {
		vi.mocked(existsSync).mockImplementation(
			(filePath: PathLike) => filePath === path
		);
		vi.mocked(readFileSync).mockImplementation((filePath: string) =>
			filePath === path ? content.replace(/\n\s*/g, "\n") : ""
		);
	}
});

describe("maybeAppendWranglerToGitIgnore", () => {
	let appendFileSyncMock: Mock;

	beforeEach(() => {
		vi.resetAllMocks();

		appendFileSyncMock = vi.mocked(appendFileSync);

		vi.mocked(statSync).mockImplementation(((path: string) => ({
			isDirectory() {
				return path.endsWith(".git");
			},
		})) as typeof statSync);
	});

	test("should not create the gitignore file if neither the .git directory not the .gitingore file exist", ({
		expect,
	}) => {
		// no .gitignore file exists
		vi.mocked(existsSync).mockImplementation(() => false);
		// neither a .git directory does
		vi.mocked(statSync).mockImplementation(() => {
			throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
		});

		maybeAppendWranglerToGitIgnore("my-project");

		expect(vi.mocked(writeFileSync)).not.toHaveBeenCalled();
		expect(appendFileSyncMock).not.toHaveBeenCalled();
	});

	test("should create a .gitignore file when .git directory exists", ({
		expect,
	}) => {
		// no .gitignore file exists
		vi.mocked(existsSync).mockImplementation(() => false);
		vi.mocked(readFileSync).mockImplementation(() => "");

		maybeAppendWranglerToGitIgnore("my-project");

		// writeFileSync created the (empty) file
		expect(vi.mocked(writeFileSync).mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "",
			  ],
			]
		`);

		// and the correct wrangler lines were appended to it
		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "# wrangler files
			.wrangler
			.dev.vars*
			!.dev.vars.example
			.env*
			!.env.example
			",
			  ],
			]
		`);
	});

	test("should append wrangler entries when the .gitignore file exists but the .git directory does not", ({
		expect,
	}) => {
		// .gitignore exists
		vi.mocked(existsSync).mockImplementation(
			(filePath: PathLike) => filePath === "my-project/.gitignore"
		);
		vi.mocked(readFileSync).mockImplementation((filePath: string) =>
			filePath === "my-project/.gitignore" ? "\nnode_modules\n.vscode\n" : ""
		);
		// .git directory does NOT exist
		vi.mocked(statSync).mockImplementation(() => {
			throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
		});

		maybeAppendWranglerToGitIgnore("my-project");

		expect(appendFileSyncMock.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "my-project/.gitignore",
			    "
			# wrangler files
			.wrangler
			.dev.vars*
			!.dev.vars.example
			.env*
			!.env.example
			",
			  ],
			]
		`);
	});
});
