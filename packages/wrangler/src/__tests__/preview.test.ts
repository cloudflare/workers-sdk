import * as childProcess from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import * as streams from "@cloudflare/cli-shared-helpers/streams";
import {
	extractConfigBindings,
	formatNoActivePreviewUrlsMessage,
	getBindingValue,
	getBranchName,
	getCommitSha,
	getPullRequestMetadata,
	getRepositoryUrl,
	previewContainerAppName,
	resolveWorkerName,
} from "@cloudflare/deploy-helpers";
import { defaultWranglerConfig } from "@cloudflare/workers-utils/config";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeEach, describe, test, vi } from "vitest";
import { logger } from "../logger";
import { clearOutputFilePath } from "../output";
import * as user from "../user";
import { mockAccountId, mockApiToken } from "./helpers/mock-account-id";
import { mockConsoleMethods } from "./helpers/mock-console";
import { mockConfirm } from "./helpers/mock-dialogs";
import { useMockIsTTY } from "./helpers/mock-istty";
import { msw } from "./helpers/msw";
import { runWrangler } from "./helpers/run-wrangler";
import {
	readWranglerConfig,
	writeRedirectedWranglerConfig,
	writeWranglerConfig,
} from "./helpers/write-wrangler-config";
import type { OutputEntry } from "../output";
import type {
	Config,
	PreviewsConfig,
	Route,
} from "@cloudflare/workers-utils/config";

const NO_ACTIVE_PREVIEW_URLS_MESSAGE =
	"Note: This Preview deployment has no active URLs.";

vi.mock("node:child_process", async () => {
	const actual =
		await vi.importActual<typeof childProcess>("node:child_process");
	return {
		...actual,
		execSync: vi.fn(actual.execSync),
	};
});

function configWithPreviews(previews: PreviewsConfig): Config {
	return {
		...defaultWranglerConfig,
		previews,
	};
}

function configForUrlGuidance(config: Partial<Config>): Config {
	return {
		...defaultWranglerConfig,
		configPath: "/test/wrangler.json",
		...config,
	};
}

const explicitlyEnabledPreviewRoute = {
	pattern: "explicit.example.com",
	custom_domain: true,
	enabled: true,
	previews_enabled: true,
} satisfies Route;
const existingRoutes = [
	{ pattern: "shop.example.com", zone_id: "z1" },
	{ pattern: "app.example.com", custom_domain: true, enabled: true },
	{
		pattern: "beta.example.com",
		custom_domain: true,
		enabled: false,
		previews_enabled: true,
	},
] satisfies Route[];

type PreviewDeploymentModulePart = {
	name: string;
	content_type: string;
	content: Uint8Array;
};

function decodeModuleContent(
	module: PreviewDeploymentModulePart | undefined
): string {
	return module ? new TextDecoder().decode(module.content) : "";
}

async function readPreviewDeploymentRequest(
	request: Request
): Promise<
	Record<string, unknown> & { modules: PreviewDeploymentModulePart[] }
> {
	// eslint-disable-next-line @typescript-eslint/no-deprecated -- formData() is the standard Web API for parsing multipart bodies; only deprecated on undici's server-side types
	const form = await request.formData();

	const metadataPart = form.get("metadata");
	if (typeof metadataPart !== "string") {
		throw new Error(
			"Preview deployment request is missing its `metadata` form part"
		);
	}
	const metadata = JSON.parse(metadataPart) as Record<string, unknown>;
	if ("modules" in metadata) {
		throw new Error(
			"Preview deployment `metadata` must not carry `modules`; modules belong in their own form parts"
		);
	}

	const moduleParts = form.getAll("files");
	if (moduleParts.length === 0) {
		throw new Error("Preview deployment request has no module file parts");
	}

	const modules = await Promise.all(
		moduleParts.map(async (part) => {
			if (!(part instanceof File)) {
				throw new Error(
					"Preview deployment module part is a plain field, not a file"
				);
			}
			return {
				name: part.name,
				content_type: part.type,
				content: new Uint8Array(await part.arrayBuffer()),
			};
		})
	);

	return { ...metadata, modules };
}

/**
 * Write a Worker entrypoint and a `wrangler.json` whose `previews` block binds
 * one Durable Object and attaches a registry-image container to it.
 */
function writeContainerPreviewConfig() {
	writeFileSync(
		"src/index.ts",
		"export class MyContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
	);
	writeFileSync(
		"wrangler.json",
		JSON.stringify({
			name: "test-worker",
			main: "src/index.ts",
			compatibility_date: "2025-01-01",
			previews: {
				durable_objects: {
					bindings: [{ name: "MY_CONTAINER", class_name: "MyContainer" }],
				},
				containers: [
					{
						class_name: "MyContainer",
						image: "registry.cloudflare.com/some-account-id/test:latest",
					},
				],
			},
		})
	);
}

/**
 * Install msw handlers for the three requests a container preview makes: a
 * lookup that misses, the preview creation, then the deployment creation.
 *
 * @param options - Preview id to report, bindings the deployment response
 * carries back, and an optional hook fired when the deployment is created.
 */
function mockContainerPreview({
	previewId,
	deploymentEnv = {},
	onCreateDeployment,
}: {
	previewId: string;
	deploymentEnv?: Record<string, unknown>;
	onCreateDeployment?: () => void;
}) {
	msw.use(
		http.get(
			`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
			() =>
				HttpResponse.json(
					{
						success: false,
						result: null,
						errors: [{ code: 10025, message: "Preview not found" }],
					},
					{ status: 404 }
				)
		),
		http.post(`*/accounts/:accountId/workers/workers/:workerId/previews`, () =>
			HttpResponse.json(
				{
					success: true,
					result: {
						id: previewId,
						name: "test-preview",
						slug: "test-preview",
						urls: ["https://test-preview.test-worker.cloudflare.app"],
						worker_name: "test-worker",
						created_on: new Date().toISOString(),
					},
				},
				{ status: 201 }
			)
		),
		http.post(
			`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
			() => {
				onCreateDeployment?.();
				return HttpResponse.json(
					{
						success: true,
						result: {
							id: `deployment-${previewId}`,
							preview_id: previewId,
							preview_name: "test-preview",
							urls: ["https://test-preview.test-worker.cloudflare.app"],
							compatibility_date: "2025-01-01",
							env: deploymentEnv,
							created_on: new Date().toISOString(),
						},
					},
					{ status: 201 }
				);
			}
		)
	);
}

function clearPreviewMetadataEnvs() {
	vi.stubEnv("GITHUB_REPOSITORY", "");
	vi.stubEnv("GITHUB_SERVER_URL", "");
	vi.stubEnv("GITHUB_EVENT_PATH", "");
	vi.stubEnv("GITHUB_REF", "");
	vi.stubEnv("CI_PROJECT_URL", "");
	vi.stubEnv("CI_REPOSITORY_URL", "");
	vi.stubEnv("CI_MERGE_REQUEST_IID", "");
	vi.stubEnv("CI_MERGE_REQUEST_PROJECT_URL", "");
	vi.stubEnv("CIRCLE_REPOSITORY_URL", "");
	vi.stubEnv("CIRCLE_PULL_REQUEST", "");
	vi.stubEnv("BUILDKITE_REPO", "");
	vi.stubEnv("BITBUCKET_GIT_HTTP_ORIGIN", "");
	vi.stubEnv("BITBUCKET_GIT_SSH_ORIGIN", "");
	vi.stubEnv("REPOSITORY_URL", "");
	vi.stubEnv("PULL_REQUEST_URL", "");
	vi.stubEnv("PULL_REQUEST_NUMBER", "");
	vi.stubEnv("PR_URL", "");
	vi.stubEnv("PR_NUMBER", "");
	vi.stubEnv("CHANGE_URL", "");
	vi.stubEnv("CHANGE_ID", "");
	vi.stubEnv("GITHUB_SHA", "");
	vi.stubEnv("CI_COMMIT_SHA", "");
	vi.stubEnv("CIRCLE_SHA1", "");
	vi.stubEnv("COMMIT_SHA", "");
	vi.stubEnv("CI_MERGE_REQUEST_TITLE", "");
	vi.stubEnv("PULL_REQUEST_TITLE", "");
}

describe("wrangler preview", () => {
	const std = mockConsoleMethods();
	runInTempDir();
	mockApiToken();
	mockAccountId();
	afterEach(() => {
		clearOutputFilePath();
		// Several container tests stub `getScopes` to grant `containers:write`.
		// `vitest.setup.ts` only clears mock calls, so without an explicit
		// restore that stub would outlive its test and silently grant the scope
		// to every later test in the file.
		vi.restoreAllMocks();
	});

	describe("resolveWorkerName", () => {
		test("should prefer WRANGLER_CI_OVERRIDE_NAME over arguments and config", ({
			expect,
		}) => {
			vi.stubEnv("WRANGLER_CI_OVERRIDE_NAME", "ci-worker");

			expect(
				resolveWorkerName(
					{ workerName: "argument-worker" },
					{ ...defaultWranglerConfig, name: "config-worker" }
				)
			).toBe("ci-worker");
		});
	});

	describe("formatNoActivePreviewUrlsMessage", () => {
		test.for([
			{
				name: "a new Preview-only custom domain",
				config: configForUrlGuidance({}),
				expectedCustomDomainConfig: {
					routes: [
						{
							pattern: "previews.example.com",
							custom_domain: true,
							enabled: false,
							previews_enabled: true,
						},
					],
				},
				expectedProductionStatus: "disabled",
			},
			{
				name: "an existing implicitly enabled production domain",
				config: configForUrlGuidance({
					routes: [
						{
							pattern: "implicit.example.com",
							custom_domain: true,
						},
					],
				}),
				expectedCustomDomainConfig: {
					routes: [
						{
							pattern: "implicit.example.com",
							custom_domain: true,
							previews_enabled: true,
						},
					],
				},
				expectedProductionStatus: "enabled (default)",
			},
			{
				name: "an existing explicitly enabled production domain",
				config: configForUrlGuidance({
					routes: [explicitlyEnabledPreviewRoute],
				}),
				expectedCustomDomainConfig: {
					routes: [explicitlyEnabledPreviewRoute],
				},
				expectedProductionStatus: "enabled",
			},
			{
				name: "an existing multi-route config with a non-custom-domain and another custom-domain route",
				config: configForUrlGuidance({ routes: existingRoutes }),
				expectedCustomDomainConfig: { routes: existingRoutes },
				expectedProductionStatus: "disabled",
			},
			{
				name: "an existing singular non-custom-domain route",
				config: configForUrlGuidance({
					route: { pattern: "shop.example.com", zone_id: "z1" },
				}),
				expectedCustomDomainConfig: {
					routes: [
						{ pattern: "shop.example.com", zone_id: "z1" },
						{
							pattern: "previews.example.com",
							custom_domain: true,
							enabled: false,
							previews_enabled: true,
						},
					],
				},
				expectedProductionStatus: "disabled",
			},
		])(
			"shows exact configuration for $name",
			(
				{ config, expectedCustomDomainConfig, expectedProductionStatus },
				{ expect }
			) => {
				const message = formatNoActivePreviewUrlsMessage(config);

				expect(message).toContain(
					JSON.stringify({ preview_urls: true }, null, 2)
				);
				expect(message).toContain(
					JSON.stringify(expectedCustomDomainConfig, null, 2)
				);
				expect(message).toContain(
					`Resulting route behavior:\n  Production: ${expectedProductionStatus}\n  Previews: enabled`
				);
			}
		);

		test("preserves a singular non-custom-domain route in TOML guidance", ({
			expect,
		}) => {
			const message = formatNoActivePreviewUrlsMessage({
				...configForUrlGuidance({
					route: { pattern: "shop.example.com", zone_id: "z1" },
				}),
				configPath: "/test/wrangler.toml",
			});

			expect(message).toContain('pattern = "shop.example.com"');
			expect(message).toContain('zone_id = "z1"');
			expect(message).toContain('pattern = "previews.example.com"');
			expect(message).toContain(
				"Replace `route` with this in your wrangler.toml"
			);
		});

		test.for([
			{
				configPath: "/test/wrangler.json",
				userConfigPath: undefined,
				configName: "wrangler.json",
				expectedWorkersDevConfig: JSON.stringify(
					{ env: { staging: { preview_urls: true } } },
					null,
					2
				),
				expectedCustomDomainConfig: JSON.stringify(
					{
						env: {
							staging: {
								routes: [
									{
										pattern: "app.example.com",
										custom_domain: true,
										previews_enabled: true,
									},
								],
							},
						},
					},
					null,
					2
				),
			},
			{
				configPath: "/test/wrangler.toml",
				userConfigPath: undefined,
				configName: "wrangler.toml",
				expectedWorkersDevConfig: "[env.staging]\npreview_urls = true",
				expectedCustomDomainConfig:
					'[[env.staging.routes]]\npattern = "app.example.com"\ncustom_domain = true\npreviews_enabled = true',
			},
			{
				configPath: "/test/generated/wrangler.json",
				userConfigPath: "/test/wrangler.toml",
				configName: "wrangler.toml",
				expectedWorkersDevConfig: "[env.staging]\npreview_urls = true",
				expectedCustomDomainConfig:
					'[[env.staging.routes]]\npattern = "app.example.com"\ncustom_domain = true\npreviews_enabled = true',
			},
		])(
			"scopes URL guidance to the selected environment in $configPath",
			(
				{
					configPath,
					userConfigPath,
					configName,
					expectedWorkersDevConfig,
					expectedCustomDomainConfig,
				},
				{ expect }
			) => {
				const message = formatNoActivePreviewUrlsMessage({
					...configForUrlGuidance({
						preview_urls: false,
						routes: [
							{
								pattern: "app.example.com",
								custom_domain: true,
								previews_enabled: false,
							},
						],
					}),
					configPath,
					userConfigPath,
					targetEnvironment: "staging",
				});

				expect(message).toContain(`Update this in your ${configName}`);
				expect(message).toContain(expectedWorkersDevConfig);
				expect(message).toContain(expectedCustomDomainConfig);
			}
		);

		test("does not ask the user to commit a change when both settings are already present", ({
			expect,
		}) => {
			const message = formatNoActivePreviewUrlsMessage(
				configForUrlGuidance({
					preview_urls: true,
					routes: [
						{
							pattern: "app.example.com",
							custom_domain: true,
							previews_enabled: true,
						},
					],
				})
			);

			expect(message).not.toContain("commit the configuration change");
		});

		test("tells the user to update, not add, an explicit preview_urls: false", ({
			expect,
		}) => {
			const message = formatNoActivePreviewUrlsMessage(
				configForUrlGuidance({ preview_urls: false })
			);

			expect(message).toContain("Update this in your wrangler.json");
		});
	});

	describe("getBranchName", () => {
		beforeEach(() => {
			vi.unstubAllEnvs();
			vi.stubEnv("WORKERS_CI_BRANCH", undefined);
			vi.stubEnv("GITHUB_REF_NAME", undefined);
			vi.stubEnv("GITHUB_HEAD_REF", undefined);
			vi.stubEnv("CI_COMMIT_REF_NAME", undefined);
			clearPreviewMetadataEnvs();
		});

		afterAll(() => {
			vi.unstubAllEnvs();
		});

		test("should prefer the Workers CI branch env var", ({ expect }) => {
			vi.stubEnv("WORKERS_CI_BRANCH", "workers-build-branch");
			vi.stubEnv("GITHUB_REF_NAME", "github-branch");
			vi.stubEnv("GITHUB_HEAD_REF", "github-head-branch");
			vi.stubEnv("CI_COMMIT_REF_NAME", "gitlab-branch");

			expect(getBranchName()).toBe("workers-build-branch");
		});

		test("should use the GitHub Actions branch env vars", ({ expect }) => {
			vi.stubEnv("GITHUB_HEAD_REF", "github-pr-branch");
			expect(getBranchName()).toBe("github-pr-branch");

			vi.stubEnv("GITHUB_HEAD_REF", undefined);
			vi.stubEnv("GITHUB_REF_NAME", "github-push-branch");
			expect(getBranchName()).toBe("github-push-branch");
		});

		test("should use the GitLab branch env var", ({ expect }) => {
			vi.stubEnv("CI_COMMIT_REF_NAME", "gitlab-branch");

			expect(getBranchName()).toBe("gitlab-branch");
		});
	});

	describe("previewContainerAppName", () => {
		const DIGEST_SUFFIX = /_[0-9a-z]{7}$/;

		test("should join worker name, preview slug, and class name with underscores", ({
			expect,
		}) => {
			expect(
				previewContainerAppName("test-worker", "feature-branch", "MyContainer")
			).toBe("test-worker_feature-branch_MyContainer");
		});

		// Worker and class names can produce values the containers API rejects.
		test.for([
			{
				reason: "a worker name that starts with a digit",
				workerName: "9-my-worker",
				className: "MyContainer",
				body: "w9-my-worker_feature-branch_MyContainer",
			},
			{
				reason: "consecutive dashes in a worker name",
				workerName: "my--worker",
				className: "MyContainer",
				body: "my-worker_feature-branch_MyContainer",
			},
			{
				reason: "a character that no application name may contain",
				workerName: "test-worker",
				className: "My$Class",
				body: "test-worker_feature-branch_My-Class",
			},
		])(
			"should normalise $reason and mark it with a digest",
			({ workerName, className, body }, { expect }) => {
				const name = previewContainerAppName(
					workerName,
					"feature-branch",
					className
				);

				expect(name).toMatch(DIGEST_SUFFIX);
				expect(name.replace(DIGEST_SUFFIX, "")).toBe(body);
			}
		);

		test("should keep apart worker names that normalise onto one another", ({
			expect,
		}) => {
			expect(
				previewContainerAppName("my--worker", "feature-branch", "MyContainer")
			).not.toBe(
				previewContainerAppName("my-worker", "feature-branch", "MyContainer")
			);
		});

		test("should cap the name at the length the API allows", ({ expect }) => {
			const name = previewContainerAppName(
				"w".repeat(300),
				"feature-branch",
				"MyContainer"
			);

			expect(name).toHaveLength(253);
			expect(name).toMatch(DIGEST_SUFFIX);
		});

		test("should keep apart worker names that differ only past that length", ({
			expect,
		}) => {
			expect(
				previewContainerAppName(
					`${"w".repeat(300)}a`,
					"feature-branch",
					"MyContainer"
				)
			).not.toBe(
				previewContainerAppName(
					`${"w".repeat(300)}b`,
					"feature-branch",
					"MyContainer"
				)
			);
		});
	});

	describe("getRepositoryUrl", () => {
		beforeEach(() => {
			vi.unstubAllEnvs();
			clearPreviewMetadataEnvs();
		});

		afterAll(() => {
			vi.unstubAllEnvs();
		});

		test("should use GitHub Actions repository env vars", ({ expect }) => {
			vi.stubEnv("GITHUB_REPOSITORY", "cloudflare/workers-sdk");

			expect(getRepositoryUrl()).toBe(
				"https://github.com/cloudflare/workers-sdk"
			);
		});

		test("should use GitHub Enterprise server URL", ({ expect }) => {
			vi.stubEnv("GITHUB_SERVER_URL", "https://github.example.com/");
			vi.stubEnv("GITHUB_REPOSITORY", "cloudflare/workers-sdk");

			expect(getRepositoryUrl()).toBe(
				"https://github.example.com/cloudflare/workers-sdk"
			);
		});

		test("should use GitLab project URL", ({ expect }) => {
			vi.stubEnv(
				"CI_PROJECT_URL",
				"https://gitlab.example.com/cloudflare/workers-sdk.git"
			);

			expect(getRepositoryUrl()).toBe(
				"https://gitlab.example.com/cloudflare/workers-sdk"
			);
		});

		test("should use and normalize git remote origin URL when in CI", ({
			expect,
		}) => {
			vi.stubEnv("CI", "true");
			vi.mocked(childProcess.execSync)
				.mockImplementationOnce(() => Buffer.from("true"))
				.mockImplementationOnce(() =>
					Buffer.from("git@git.example.com:acme/worker-project.git\n")
				);

			expect(getRepositoryUrl()).toBe(
				"https://git.example.com/acme/worker-project"
			);
		});

		test("should not shell out to the local git remote outside CI", ({
			expect,
		}) => {
			vi.stubEnv("CI", undefined);

			expect(getRepositoryUrl()).toBeUndefined();
			expect(childProcess.execSync).not.toHaveBeenCalled();
		});
	});

	describe("getPullRequestMetadata", () => {
		beforeEach(() => {
			vi.unstubAllEnvs();
			clearPreviewMetadataEnvs();
		});

		afterAll(() => {
			vi.unstubAllEnvs();
		});

		test("should use direct pull request URL env vars", ({ expect }) => {
			vi.stubEnv(
				"PULL_REQUEST_URL",
				"https://git.example.com/acme/worker-project/pulls/13"
			);
			vi.stubEnv("PULL_REQUEST_NUMBER", "13");
			vi.stubEnv("PULL_REQUEST_TITLE", "Add a cool new feature");

			expect(getPullRequestMetadata()).toEqual({
				number: "13",
				url: "https://git.example.com/acme/worker-project/pulls/13",
				title: "Add a cool new feature",
			});
		});

		test("should use GitHub event pull request metadata", ({ expect }) => {
			writeFileSync(
				"github-event.json",
				JSON.stringify({
					pull_request: {
						number: 13,
						html_url: "https://github.com/acme/worker-project/pull/13",
						title: "Add a cool new feature",
					},
				})
			);
			vi.stubEnv("GITHUB_EVENT_PATH", "github-event.json");

			expect(getPullRequestMetadata()).toEqual({
				number: "13",
				url: "https://github.com/acme/worker-project/pull/13",
				title: "Add a cool new feature",
			});
		});

		test("should not fail when the GitHub event pull request has no title", ({
			expect,
		}) => {
			writeFileSync(
				"github-event.json",
				JSON.stringify({
					pull_request: {
						number: 13,
						html_url: "https://github.com/acme/worker-project/pull/13",
					},
				})
			);
			vi.stubEnv("GITHUB_EVENT_PATH", "github-event.json");

			expect(getPullRequestMetadata()).toEqual({
				number: "13",
				url: "https://github.com/acme/worker-project/pull/13",
			});
		});

		test("should not recover a title from the GITHUB_REF fallback", ({
			expect,
		}) => {
			vi.stubEnv("GITHUB_REF", "refs/pull/13/merge");
			vi.stubEnv("GITHUB_REPOSITORY", "acme/worker-project");

			expect(getPullRequestMetadata()).toEqual({
				number: "13",
				url: "https://github.com/acme/worker-project/pull/13",
			});
		});

		test("should use GitLab merge request metadata", ({ expect }) => {
			vi.stubEnv(
				"CI_PROJECT_URL",
				"https://gitlab.example.com/acme/worker-project"
			);
			vi.stubEnv("CI_MERGE_REQUEST_IID", "13");
			vi.stubEnv("CI_MERGE_REQUEST_TITLE", "Add a cool new feature");

			expect(getPullRequestMetadata()).toEqual({
				number: "13",
				url: "https://gitlab.example.com/acme/worker-project/-/merge_requests/13",
				title: "Add a cool new feature",
			});
		});

		test("should treat a blank title the same as a missing one", ({
			expect,
		}) => {
			vi.stubEnv(
				"CI_PROJECT_URL",
				"https://gitlab.example.com/acme/worker-project"
			);
			vi.stubEnv("CI_MERGE_REQUEST_IID", "13");
			vi.stubEnv("CI_MERGE_REQUEST_TITLE", "   ");

			expect(getPullRequestMetadata()).toEqual({
				number: "13",
				url: "https://gitlab.example.com/acme/worker-project/-/merge_requests/13",
			});
		});
	});

	describe("getCommitSha", () => {
		beforeEach(() => {
			vi.unstubAllEnvs();
			clearPreviewMetadataEnvs();
		});

		afterAll(() => {
			vi.unstubAllEnvs();
		});

		test("should use the GitHub Actions commit SHA", ({ expect }) => {
			vi.stubEnv("GITHUB_SHA", "abc123def456");

			expect(getCommitSha()).toBe("abc123def456");
		});

		test("should use the GitLab CI commit SHA", ({ expect }) => {
			vi.stubEnv("CI_COMMIT_SHA", "def456abc123");

			expect(getCommitSha()).toBe("def456abc123");
		});

		test("should use the CircleCI commit SHA", ({ expect }) => {
			vi.stubEnv("CIRCLE_SHA1", "123abc456def");

			expect(getCommitSha()).toBe("123abc456def");
		});

		test("should use the generic COMMIT_SHA fallback", ({ expect }) => {
			vi.stubEnv("COMMIT_SHA", "789fed321cba");

			expect(getCommitSha()).toBe("789fed321cba");
		});

		test("should prefer GitHub Actions over other providers", ({ expect }) => {
			vi.stubEnv("GITHUB_SHA", "github-sha");
			vi.stubEnv("CI_COMMIT_SHA", "gitlab-sha");
			vi.stubEnv("CIRCLE_SHA1", "circleci-sha");
			vi.stubEnv("COMMIT_SHA", "generic-sha");

			expect(getCommitSha()).toBe("github-sha");
		});

		test("should return undefined when no commit SHA env var is set", ({
			expect,
		}) => {
			expect(getCommitSha()).toBeUndefined();
		});
	});

	describe("getBindingValue", () => {
		test("should show the scope of global rate limit bindings", ({
			expect,
		}) => {
			expect(
				getBindingValue({
					type: "ratelimit",
					namespace_id: "1001",
					scope: "global",
				})
			).toBe("1001, global");
			expect(getBindingValue({ type: "ratelimit", namespace_id: "1002" })).toBe(
				"1002"
			);
		});
	});

	describe("extractConfigBindings", () => {
		test("should extract ratelimits, sending scope only when it is global", ({
			expect,
		}) => {
			const config = configWithPreviews({
				ratelimits: [
					{
						name: "GLOBAL_RL",
						namespace_id: "1001",
						simple: { limit: 100, period: 60 },
						scope: "global",
					},
					{
						name: "LOCAL_RL",
						namespace_id: "1003",
						simple: { limit: 10, period: 60 },
					},
				],
			});
			const bindings = extractConfigBindings(config);
			expect(bindings.GLOBAL_RL).toStrictEqual({
				type: "ratelimit",
				namespace_id: "1001",
				simple: { limit: 100, period: 60 },
				scope: "global",
			});
			expect(bindings.LOCAL_RL).toStrictEqual({
				type: "ratelimit",
				namespace_id: "1003",
				simple: { limit: 10, period: 60 },
			});
		});

		test("should extract vars as plain_text bindings", ({ expect }) => {
			const config = configWithPreviews({
				vars: { VAR1: "value1", VAR2: "value2" },
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toMatchObject({
				VAR1: { type: "plain_text", text: "value1" },
				VAR2: { type: "plain_text", text: "value2" },
			});
		});

		test("should extract non-string vars as json bindings so the runtime preserves the native shape", ({
			expect,
		}) => {
			const config = configWithPreviews({
				vars: {
					ALLOWLIST: ["a@example.com", "b@example.com"],
					CONFIG: { feature: true, retries: 3 },
					COUNT: 42,
					ENABLED: true,
				},
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toMatchObject({
				ALLOWLIST: { type: "json", json: ["a@example.com", "b@example.com"] },
				CONFIG: { type: "json", json: { feature: true, retries: 3 } },
				COUNT: { type: "json", json: 42 },
				ENABLED: { type: "json", json: true },
			});
		});

		test("should extract kv_namespaces", ({ expect }) => {
			const config = configWithPreviews({
				kv_namespaces: [{ binding: "MY_KV", id: "kv-id-123" }],
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toMatchObject({
				MY_KV: { type: "kv_namespace", namespace_id: "kv-id-123" },
			});
		});

		test("should extract d1_databases", ({ expect }) => {
			const config = configWithPreviews({
				d1_databases: [
					{ binding: "DB", database_id: "db-id-123", database_name: "my-db" },
				],
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toMatchObject({
				DB: { type: "d1", database_id: "db-id-123", database_name: "my-db" },
			});
		});

		test("should extract r2_buckets", ({ expect }) => {
			const config = configWithPreviews({
				r2_buckets: [
					{
						binding: "BUCKET",
						bucket_name: "my-bucket",
						jurisdiction: "eu",
					},
				],
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toMatchObject({
				BUCKET: {
					type: "r2_bucket",
					bucket_name: "my-bucket",
					jurisdiction: "eu",
				},
			});
		});

		test("should extract services", ({ expect }) => {
			const config = configWithPreviews({
				services: [
					{
						binding: "API",
						service: "api-worker",
						environment: "staging",
						entrypoint: "default",
					},
				],
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toMatchObject({
				API: {
					type: "service",
					service: "api-worker",
					environment: "staging",
					entrypoint: "default",
				},
			});
		});

		test("should extract durable_objects bindings", ({ expect }) => {
			const config = configWithPreviews({
				durable_objects: {
					bindings: [
						{
							name: "COUNTER",
							class_name: "Counter",
							script_name: "counter-worker",
						},
					],
				},
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toMatchObject({
				COUNTER: {
					type: "durable_object_namespace",
					class_name: "Counter",
					script_name: "counter-worker",
				},
			});
		});

		test("should extract oidc_tokens, keeping alg only when set", ({
			expect,
		}) => {
			const config = configWithPreviews({
				oidc_tokens: [
					{ binding: "API_TOKEN", audience: "https://api.example.com" },
					{
						binding: "ENTRA_TOKEN",
						audience: "api://AzureADTokenExchange",
						alg: "RS256",
					},
				],
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toEqual({
				API_TOKEN: { type: "oidc_token", audience: "https://api.example.com" },
				ENTRA_TOKEN: {
					type: "oidc_token",
					audience: "api://AzureADTokenExchange",
					alg: "RS256",
				},
			});
		});

		test("should extract federated_credentials with their provider fields, without `remote`", ({
			expect,
		}) => {
			const config = configWithPreviews({
				federated_credentials: [
					{
						binding: "ORDERS_AWS",
						provider: "aws",
						role_arn: "arn:aws:iam::123456789012:role/orders-preview",
						region: "eu-west-1",
						// Only for local development: the API refuses it.
						remote: true,
					},
				],
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toEqual({
				ORDERS_AWS: {
					type: "federated_credential",
					provider: "aws",
					role_arn: "arn:aws:iam::123456789012:role/orders-preview",
					region: "eu-west-1",
				},
			});
		});

		test("should return empty object when no previews block", ({ expect }) => {
			const config = { ...defaultWranglerConfig, previews: undefined };
			const bindings = extractConfigBindings(config);
			expect(bindings).toEqual({});
		});

		test("should extract multiple binding types", ({ expect }) => {
			const config = configWithPreviews({
				vars: { MY_VAR: "value" },
				kv_namespaces: [{ binding: "MY_KV", id: "kv-123" }],
				d1_databases: [
					{ binding: "MY_DB", database_id: "db-123", database_name: "test" },
				],
			});
			const bindings = extractConfigBindings(config);
			expect(Object.values(bindings).map((b) => b.type)).toEqual([
				"plain_text",
				"kv_namespace",
				"d1",
			]);
		});

		test("should extract ai_search and ai_search_namespaces", ({ expect }) => {
			const config = configWithPreviews({
				ai_search_namespaces: [
					{ binding: "AI_SEARCH", namespace: "preview-ns" },
				],
				ai_search: [{ binding: "SEARCH", instance_name: "preview-instance" }],
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toMatchObject({
				AI_SEARCH: { type: "ai_search_namespace", namespace: "preview-ns" },
				SEARCH: { type: "ai_search", instance_name: "preview-instance" },
			});
		});

		test("should extract additional supported preview binding types", ({
			expect,
		}) => {
			const config = configWithPreviews({
				queues: {
					producers: [{ binding: "MY_QUEUE", queue: "queue-name" }],
				},
				vectorize: [{ binding: "MY_VECTOR", index_name: "idx" }],
				hyperdrive: [{ binding: "MY_HYPERDRIVE", id: "hyper-id" }],
				analytics_engine_datasets: [
					{ binding: "MY_AE", dataset: "dataset-name" },
				],
				browser: { binding: "MY_BROWSER" },
				analytics: { binding: "MY_ANALYTICS_SQL" },
				stream: { binding: "MY_STREAM" },
				version_metadata: { binding: "MY_VERSION_METADATA" },
				flagship: [{ binding: "MY_FLAGS", app_id: "flagship-app-id" }],
				oidc_tokens: [
					{ binding: "MY_TOKEN", audience: "https://api.example.com" },
					{
						binding: "MY_RSA_TOKEN",
						audience: "api://token-exchange",
						alg: "RS256",
					},
				],
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toMatchObject({
				MY_QUEUE: { type: "queue", queue_name: "queue-name" },
				MY_VECTOR: { type: "vectorize", index_name: "idx" },
				MY_HYPERDRIVE: { type: "hyperdrive", id: "hyper-id" },
				MY_AE: { type: "analytics_engine", dataset: "dataset-name" },
				MY_BROWSER: { type: "browser" },
				MY_ANALYTICS_SQL: { type: "analytics" },
				MY_STREAM: { type: "stream" },
				MY_VERSION_METADATA: { type: "version_metadata" },
				MY_FLAGS: { type: "flagship", app_id: "flagship-app-id" },
				MY_TOKEN: { type: "oidc_token", audience: "https://api.example.com" },
				MY_RSA_TOKEN: {
					type: "oidc_token",
					audience: "api://token-exchange",
					alg: "RS256",
				},
			});
			expect(bindings.MY_TOKEN).not.toHaveProperty("alg");
		});

		test("should pass cross_account_grant on service bindings", ({
			expect,
		}) => {
			const config = configWithPreviews({
				services: [
					{
						binding: "API",
						service: "api-worker",
						// cross_account_grant is internal/non-public-facing on
						// the typed schema; mirror how callers set it at
						// runtime (deploy path supports the same field).
						cross_account_grant: "grant-target",
					} as {
						binding: string;
						service: string;
						cross_account_grant: string;
					},
				],
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toMatchObject({
				API: {
					type: "service",
					service: "api-worker",
					cross_account_grant: "grant-target",
				},
			});
		});

		test("should fold unsafe.bindings into the previews env", ({ expect }) => {
			const config = configWithPreviews({
				unsafe: {
					bindings: [
						{
							type: "service",
							name: "VPC_BRIDGE",
							service: "vpc-bridge-worker",
							cross_account_grant: "grant-target",
						},
					],
				},
			});
			const bindings = extractConfigBindings(config);
			expect(bindings).toMatchObject({
				VPC_BRIDGE: {
					type: "service",
					service: "vpc-bridge-worker",
					cross_account_grant: "grant-target",
				},
			});
		});
	});

	describe("preview command", () => {
		beforeEach(() => {
			vi.stubEnv("CI", undefined);
			clearPreviewMetadataEnvs();
			mkdirSync("src", { recursive: true });
			writeFileSync(
				"src/index.ts",
				"export default { fetch() { return new Response('ok'); } };"
			);
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					previews: {
						vars: { ENVIRONMENT: "preview" },
						kv_namespaces: [{ binding: "MY_KV", id: "preview-kv-id" }],
					},
				})
			);
			msw.resetHandlers();
			msw.use(
				http.get(`*/accounts/:accountId/workers/workers/:workerId`, () =>
					HttpResponse.json({
						success: true,
						result: {
							previews_base_config: {},
						},
					})
				)
			);
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments/latest`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [
									{ code: 10025, message: "Preview deployment not found" },
								],
							},
							{ status: 404 }
						)
				)
			);
		});

		describe("configuration onboarding", () => {
			const { setIsTTY } = useMockIsTTY();
			const addPreviewBaseConfigPrompt =
				"Would you like Wrangler to add this configuration to your local configuration file?";
			const namedEnvironmentsMessage =
				"Wrangler found named environments in your configuration. Pass `--env <environment>` to target a named environment, or omit `--env` to target the top-level Worker.\nSee https://developers.cloudflare.com/workers/previews/compare-workflows/#wrangler-environments for more information.";
			const previewBaseConfigMessage =
				"Wrangler detected Preview configuration set via the Cloudflare Dashboard:";

			test.for(["wrangler.json", "wrangler.toml"])(
				"warns about named environments in $0 when --env is omitted",
				async (configPath, { expect }) => {
					writeWranglerConfig(
						{
							name: "test-worker",
							main: "src/index.ts",
							env: { staging: { vars: { API_HOST: "staging.example.com" } } },
						},
						configPath
					);

					await expect(
						runWrangler(
							`preview --name test-preview --config ${configPath} --ignore-base-config`
						)
					).rejects.toThrow("missing a `previews` block");

					expect(
						stripVTControlCharacters(std.warn).replace(/\s+/g, " ")
					).toContain(namedEnvironmentsMessage.replace(/\s+/g, " "));
				}
			);

			test("preserves environment diagnostics when --env is supplied", async ({
				expect,
			}) => {
				writeWranglerConfig(
					{
						name: "test-worker",
						main: "src/index.ts",
						vars: { ENVIRONMENT: "production" },
						env: { staging: {} },
					},
					"wrangler.json"
				);

				await expect(
					runWrangler(
						"preview --name test-preview --config wrangler.json --env staging --ignore-base-config"
					)
				).rejects.toThrow("missing a `previews` block");

				expect(std.warn).toContain("env.staging");
				expect(std.warn).toContain("not inherited by environments.");
				expect(std.warn).not.toContain(namedEnvironmentsMessage);
			});

			test("does not emit human named-environment guidance in JSON mode", async ({
				expect,
			}) => {
				writeWranglerConfig(
					{
						name: "test-worker",
						main: "src/index.ts",
						env: { staging: {} },
					},
					"wrangler.json"
				);

				await expect(
					runWrangler(
						"preview --name test-preview --config wrangler.json --json --ignore-base-config"
					)
				).rejects.toThrow("missing a previews block");

				expect(std.warn).not.toContain(namedEnvironmentsMessage);
				expect(JSON.parse(std.out)).toEqual({
					error: "Your Wrangler configuration is missing a previews block",
					suggested_config: { previews: {} },
				});
			});

			test.for(["wrangler.toml", "wrangler.json", "wrangler.jsonc"])(
				"onboards a rich Preview Base into $0 and deploys it",
				async (configPath, { expect }) => {
					writeWranglerConfig(
						{
							name: "test-worker",
							main: "src/index.ts",
							compatibility_date: "2025-01-01",
							vars: { ENVIRONMENT: "production" },
							d1_databases: [
								{
									binding: "DB",
									database_name: "production-database",
									database_id: "production-database-id",
								},
							],
							durable_objects: {
								bindings: [{ name: "DO", class_name: "ProductionDO" }],
							},
						},
						configPath
					);
					setIsTTY(true);
					mockConfirm({
						text: addPreviewBaseConfigPrompt,
						options: { defaultValue: true },
						result: true,
					});
					msw.use(
						http.get(`*/accounts/:accountId/workers/workers/:workerId`, () =>
							HttpResponse.json({
								success: true,
								result: {
									previews_base_config: {
										observability: {
											enabled: true,
											head_sampling_rate: 0.5,
										},
										logpush: true,
										limits: { cpu_ms: 10, subrequests: 100 },
										placement: { mode: "smart" },
										cache: { enabled: true },
										tail_consumers: [{ name: "tail-worker" }],
										env: {
											ENVIRONMENT: {
												type: "plain_text",
												text: "preview",
											},
											EMPTY_OBJECT: { type: "json", json: {} },
											EMPTY_ARRAY: { type: "json", json: [] },
											DB: { type: "d1", id: "preview-db-id" },
											DB_CANONICAL: {
												type: "d1",
												database_id: "preview-db-canonical-id",
												id: "preview-db-legacy-id",
											},
											AI: { type: "ai", staging: true },
											SERVICE: {
												type: "service",
												service: "service-worker",
												environment: "staging",
												cross_account_grant: "must-not-be-printed",
											},
											OPAQUE: {
												type: "custom_binding",
												api_key: "must-not-be-printed",
											},
											PREVIEW_KEY: {
												type: "secret_key",
												key: "must-not-be-printed",
											},
										},
									},
								},
							})
						),
						http.get(
							`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
							() =>
								HttpResponse.json({
									success: true,
									result: {
										id: "preview-id",
										name: "test-preview",
										slug: "test-preview",
										worker_name: "test-worker",
										created_on: new Date().toISOString(),
									},
								})
						),
						http.patch(
							`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
							async ({ request }) => {
								expect(await request.json()).toEqual({
									observability: {
										enabled: true,
										head_sampling_rate: 0.5,
									},
									logpush: true,
									tail_consumers: [{ name: "tail-worker" }],
								});
								return HttpResponse.json({
									success: true,
									result: {
										id: "preview-id",
										name: "test-preview",
										slug: "test-preview",
										worker_name: "test-worker",
										created_on: new Date().toISOString(),
									},
								});
							}
						),
						http.post(
							`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
							async ({ request }) => {
								const deployment = await readPreviewDeploymentRequest(request);
								expect(deployment).toMatchObject({
									placement: { mode: "smart" },
									limits: { cpu_ms: 10, subrequests: 100 },
									cache: { enabled: true },
									env: {
										ENVIRONMENT: { type: "plain_text", text: "preview" },
										EMPTY_OBJECT: { type: "json", json: {} },
										EMPTY_ARRAY: { type: "json", json: [] },
										DB: { type: "d1", database_id: "preview-db-id" },
										DB_CANONICAL: {
											type: "d1",
											database_id: "preview-db-canonical-id",
										},
										AI: { type: "ai", staging: true },
									},
								});
								expect(deployment.env).not.toHaveProperty("SERVICE");
								expect(JSON.stringify(deployment)).not.toContain(
									"must-not-be-printed"
								);
								return HttpResponse.json({
									success: true,
									result: {
										id: "deployment-id",
										preview_id: "preview-id",
										preview_name: "test-preview",
										urls: [],
										compatibility_date: "2025-01-01",
										env: {
											ENVIRONMENT: { type: "plain_text", text: "preview" },
										},
										created_on: new Date().toISOString(),
									},
								});
							}
						)
					);

					await runWrangler(
						`preview --name test-preview --config ${configPath}`
					);

					expect(std.out).not.toContain("Deployment ID:");
					expect(std.info).toContain(previewBaseConfigMessage);
					expect(std.info).not.toContain("--ignore-base-config");
					expect(std.info).not.toContain(
						"The following remote values can be added"
					);
					expect(std.info).toContain("preview-db-id");
					expect(std.info).not.toContain("production-database-id");
					expect(std.warn).toContain(
						"These settings have limitations in Worker Previews: Service Bindings."
					);
					expect(std.warn.replace(/\s+/g, " ")).toContain(
						"Wrangler did not add them automatically. Review the limitations, then decide how you want to configure them for your Preview."
					);
					expect(std.warn).not.toContain(
						"Replace each <REPLACE_ME> placeholder with a Preview-safe value."
					);
					expect(std.warn).not.toContain(
						"This Worker uses Durable Objects. They are not included in the suggested Preview configuration."
					);
					expect(`${std.out}${std.info}${std.warn}${std.err}`).not.toContain(
						"must-not-be-printed"
					);

					expect(readWranglerConfig(configPath)).toMatchObject({
						previews: {
							observability: { enabled: true, head_sampling_rate: 0.5 },
							logpush: true,
							limits: { cpu_ms: 10, subrequests: 100 },
							placement: { mode: "smart" },
							cache: { enabled: true },
							tail_consumers: [{ service: "tail-worker" }],
							ai: { binding: "AI", staging: true },
							vars: {
								ENVIRONMENT: "preview",
								EMPTY_OBJECT: {},
								EMPTY_ARRAY: [],
							},
							d1_databases: [
								{ binding: "DB", database_id: "preview-db-id" },
								{
									binding: "DB_CANONICAL",
									database_id: "preview-db-canonical-id",
								},
							],
						},
					});
				}
			);

			test("shows and writes an environment-scoped Preview Base proposal", async ({
				expect,
			}) => {
				writeWranglerConfig(
					{
						name: "test-worker",
						main: "src/index.ts",
						env: { staging: { name: "test-worker-staging" } },
					},
					"wrangler.json"
				);
				setIsTTY(true);
				mockConfirm({
					text: addPreviewBaseConfigPrompt,
					options: { defaultValue: true },
					result: true,
				});
				msw.use(
					http.get(`*/accounts/:accountId/workers/workers/:workerId`, () =>
						HttpResponse.json({
							success: true,
							result: {
								previews_base_config: {
									observability: { enabled: true },
								},
							},
						})
					)
				);
				mockContainerPreview({ previewId: "preview-environment-base" });

				await runWrangler(
					"preview --name test-preview --config wrangler.json --env staging"
				);

				expect(std.info).toContain(previewBaseConfigMessage);
				expect(std.info).toContain('"env": {');
				expect(std.info).toContain('"staging": {');
				expect(std.info).toContain('"previews": {');
				expect(
					readWranglerConfig("wrangler.json").env?.staging?.previews
				).toEqual({ observability: { enabled: true } });
			});

			test.for(["wrangler.json", "wrangler.jsonc"])(
				"onboards sparse Preview Base settings into $0",
				async (configPath, { expect }) => {
					writeWranglerConfig(
						{
							name: "test-worker",
							main: "src/index.ts",
							compatibility_date: "2025-01-01",
							kv_namespaces: [
								{
									binding: "SESSIONS",
									id: "production-kv-id",
								},
							],
						},
						configPath
					);
					setIsTTY(true);
					mockConfirm({
						text: addPreviewBaseConfigPrompt,
						options: { defaultValue: true },
						result: true,
					});
					msw.use(
						http.get(`*/accounts/:accountId/workers/workers/:workerId`, () =>
							HttpResponse.json({
								success: true,
								result: {
									previews_base_config: {
										limits: { subrequests: 100 },
									},
								},
							})
						)
					);
					mockContainerPreview({ previewId: "preview-sparse-base" });

					await runWrangler(
						`preview --name test-preview --config ${configPath}`
					);

					expect(readWranglerConfig(configPath).previews).toEqual({
						limits: { subrequests: 100 },
					});
					expect(std.info).not.toContain("production-kv-id");
					expect(std.warn).toContain(
						"These bindings are configured for your production Worker but not for Previews:"
					);
					expect(std.warn).toContain("SESSIONS");
					expect(std.warn).toContain(
						"Parts of your Worker that depend on these bindings may not work correctly in the Preview."
					);
					expect(std.warn).toContain(
						"https://developers.cloudflare.com/workers/previews/configuration/"
					);
					expect(std.warn).toContain(
						"https://developers.cloudflare.com/workers/previews/resources/"
					);
					expect(`${std.out}${std.info}${std.warn}${std.err}`).not.toContain(
						"production-kv-id"
					);
				}
			);

			test.for([
				{
					name: "empty limits",
					baseConfig: { limits: {} },
					expected: { limits: {} },
				},
				{
					name: "empty tail consumers",
					baseConfig: { tail_consumers: [] },
					expected: { tail_consumers: [] },
				},
			])(
				"onboards Preview Base $name",
				async ({ baseConfig, expected }, { expect }) => {
					writeWranglerConfig(
						{
							name: "test-worker",
							main: "src/index.ts",
							compatibility_date: "2025-01-01",
						},
						"wrangler.json"
					);
					setIsTTY(true);
					mockConfirm({
						text: addPreviewBaseConfigPrompt,
						options: { defaultValue: true },
						result: true,
					});
					msw.use(
						http.get(`*/accounts/:accountId/workers/workers/:workerId`, () =>
							HttpResponse.json({
								success: true,
								result: { previews_base_config: baseConfig },
							})
						)
					);
					mockContainerPreview({ previewId: "preview-empty-setting" });

					await runWrangler(
						"preview --name test-preview --config wrangler.json"
					);

					expect(readWranglerConfig("wrangler.json").previews).toEqual(
						expected
					);
				}
			);

			test("falls back to guidance for commented TOML", async ({ expect }) => {
				writeWranglerConfig(
					{
						name: "test-worker",
						main: "src/index.ts",
						compatibility_date: "2025-01-01",
					},
					"wrangler.toml"
				);
				const originalConfig = `# Keep this comment.\n${readFileSync(
					"wrangler.toml",
					"utf8"
				)}`;
				writeFileSync("wrangler.toml", originalConfig);
				setIsTTY(true);
				msw.use(
					http.get(`*/accounts/:accountId/workers/workers/:workerId`, () =>
						HttpResponse.json({
							success: true,
							result: { previews_base_config: { logpush: true } },
						})
					)
				);
				let deploymentRequests = 0;
				mockContainerPreview({
					previewId: "preview-commented-toml",
					onCreateDeployment: () => deploymentRequests++,
				});

				await expect(
					runWrangler("preview --name test-preview --config wrangler.toml")
				).rejects.toThrow(
					"Your Wrangler configuration is missing a `previews` block. Add the following to your configuration file:\n[previews]\nlogpush = true"
				);

				expect(readFileSync("wrangler.toml", "utf8")).toBe(originalConfig);
				expect(deploymentRequests).toBe(0);
			});

			test("suggests an empty previews block for an empty Worker", async ({
				expect,
			}) => {
				writeWranglerConfig(
					{ name: "test-worker", main: "src/index.ts" },
					"wrangler.json"
				);
				const originalConfig = readFileSync("wrangler.json", "utf8");
				let deploymentRequests = 0;
				mockContainerPreview({
					previewId: "preview-empty-base",
					onCreateDeployment: () => deploymentRequests++,
				});
				setIsTTY(true);

				await expect(
					runWrangler(
						"preview --name test-preview --config wrangler.json --json"
					)
				).rejects.toThrow("missing a previews block");

				expect(deploymentRequests).toBe(0);
				expect(JSON.parse(std.out)).toEqual({
					error: "Your Wrangler configuration is missing a previews block",
					suggested_config: { previews: {} },
				});
				expect(std.info).toBe("");
				expect(readFileSync("wrangler.json", "utf8")).toBe(originalConfig);
			});

			test("keeps an explicit empty previews block without prompting", async ({
				expect,
			}) => {
				writeWranglerConfig(
					{ name: "test-worker", main: "src/index.ts", previews: {} },
					"wrangler.json"
				);
				let previewBaseRequests = 0;
				msw.use(
					http.get(`*/accounts/:accountId/workers/workers/:workerId`, () => {
						previewBaseRequests++;
						return HttpResponse.json({
							success: true,
							result: { previews_base_config: { logpush: true } },
						});
					})
				);
				mockContainerPreview({ previewId: "preview-explicit-empty" });
				setIsTTY(true);

				await runWrangler("preview --name test-preview --config wrangler.json");

				expect(previewBaseRequests).toBe(0);
				expect(readWranglerConfig("wrangler.json").previews).toEqual({});
			});

			test("rejects generated placeholders before onboarding or deployment", async ({
				expect,
			}) => {
				writeWranglerConfig(
					{
						name: "test-worker",
						main: "src/index.ts",
						previews: { vars: { API_URL: "<REPLACE_ME>" } },
					},
					"wrangler.json"
				);
				const originalConfig = readFileSync("wrangler.json", "utf8");
				let previewBaseRequests = 0;
				let deploymentRequests = 0;
				msw.use(
					http.get(`*/accounts/:accountId/workers/workers/:workerId`, () => {
						previewBaseRequests++;
						return HttpResponse.json({ success: true, result: {} });
					})
				);
				mockContainerPreview({
					previewId: "preview-placeholder",
					onCreateDeployment: () => deploymentRequests++,
				});
				setIsTTY(true);

				await expect(
					runWrangler(
						"preview --name test-preview --config wrangler.json --json"
					)
				).rejects.toThrow("still contains <REPLACE_ME>");

				expect(previewBaseRequests).toBe(0);
				expect(deploymentRequests).toBe(0);
				expect(std.out).toBe("");
				expect(std.info).toBe("");
				expect(readFileSync("wrangler.json", "utf8")).toBe(originalConfig);
			});

			test("rejects generated placeholder keys before deployment", async ({
				expect,
			}) => {
				writeWranglerConfig(
					{
						name: "test-worker",
						main: "src/index.ts",
						previews: { vars: { "<REPLACE_ME>": "preview-safe-value" } },
					},
					"wrangler.json"
				);
				let previewBaseRequests = 0;
				let deploymentRequests = 0;
				msw.use(
					http.get(`*/accounts/:accountId/workers/workers/:workerId`, () => {
						previewBaseRequests++;
						return HttpResponse.json({ success: true, result: {} });
					})
				);
				mockContainerPreview({
					previewId: "preview-placeholder-key",
					onCreateDeployment: () => deploymentRequests++,
				});

				await expect(
					runWrangler(
						"preview --name test-preview --config wrangler.json --json"
					)
				).rejects.toThrow("still contains <REPLACE_ME>");

				expect(previewBaseRequests).toBe(0);
				expect(deploymentRequests).toBe(0);
			});

			// https://github.com/cloudflare/workers-sdk/issues/16775
			test("rejects Preview KV, D1 and R2 bindings without a resource before deployment", async ({
				expect,
			}) => {
				writeWranglerConfig(
					{
						name: "test-worker",
						main: "src/index.ts",
						previews: {
							kv_namespaces: [
								{ binding: "CACHE", id: "preview-kv-id" },
								{ binding: "SESSION" },
							],
							d1_databases: [{ binding: "DB" }],
							r2_buckets: [{ binding: "BUCKET" }],
						},
					},
					"wrangler.json"
				);
				let deploymentRequests = 0;
				mockContainerPreview({
					previewId: "preview-missing-resource",
					onCreateDeployment: () => deploymentRequests++,
				});

				const error = await runWrangler(
					"preview --name test-preview --config wrangler.json"
				).catch((e: unknown) => e);

				expect(error).toBeInstanceOf(Error);
				expect((error as Error).message).toMatchInlineSnapshot(`
					"Wrangler does not create resources for Previews, so each of these bindings needs an existing Preview-safe resource:
					- previews.kv_namespaces[1] ("SESSION") has no "id".
					- previews.d1_databases[0] ("DB") has no "database_id".
					- previews.r2_buckets[0] ("BUCKET") has no "bucket_name".
					Learn more: https://developers.cloudflare.com/workers/previews/configuration/#wrangler-configuration-file"
				`);
				expect(deploymentRequests).toBe(0);
			});

			test("names the environment of a Preview KV binding without an id", async ({
				expect,
			}) => {
				writeWranglerConfig(
					{
						name: "test-worker",
						main: "src/index.ts",
						env: {
							staging: {
								previews: { kv_namespaces: [{ binding: "SESSION" }] },
							},
						},
					},
					"wrangler.json"
				);
				let deploymentRequests = 0;
				mockContainerPreview({
					previewId: "preview-missing-resource-env",
					onCreateDeployment: () => deploymentRequests++,
				});

				await expect(
					runWrangler(
						"preview --name test-preview --config wrangler.json --env staging"
					)
				).rejects.toThrow(
					'env.staging.previews.kv_namespaces[0] ("SESSION") has no "id".'
				);
				expect(deploymentRequests).toBe(0);
			});

			test("allows Preview values that only contain the placeholder text", async ({
				expect,
			}) => {
				writeWranglerConfig(
					{
						name: "test-worker",
						main: "src/index.ts",
						previews: { vars: { API_URL: "prefix-<REPLACE_ME>" } },
					},
					"wrangler.json"
				);
				mockContainerPreview({ previewId: "preview-placeholder-substring" });

				await runWrangler(
					"preview --name test-preview --config wrangler.json --json"
				);

				expect(JSON.parse(std.out)).toMatchObject({
					preview: { id: "preview-placeholder-substring" },
				});
			});

			test("does not prompt, log, or mutate config for JSON onboarding", async ({
				expect,
			}) => {
				writeWranglerConfig(
					{ name: "test-worker", main: "src/index.ts" },
					"wrangler.json"
				);
				const originalConfig = readFileSync("wrangler.json", "utf8");
				msw.use(
					http.get(`*/accounts/:accountId/workers/workers/:workerId`, () =>
						HttpResponse.json({
							success: true,
							result: {
								previews_base_config: {
									env: {
										API_URL: {
											type: "plain_text",
											text: "https://preview.example.com",
										},
										SECRET: { type: "secret_text" },
									},
								},
							},
						})
					)
				);
				setIsTTY(true);

				await expect(
					runWrangler(
						"preview --name test-preview --config wrangler.json --json"
					)
				).rejects.toThrow("missing a previews block");

				expect(JSON.parse(std.out)).toEqual({
					error: "Your Wrangler configuration is missing a previews block",
					suggested_config: {
						previews: {
							vars: { API_URL: "https://preview.example.com" },
						},
					},
				});
				expect(std.info).toBe("");
				expect(readFileSync("wrangler.json", "utf8")).toBe(originalConfig);
			});
		});

		test("should create a new preview with defaults applied", async ({
			expect,
		}) => {
			let lookupPreviewUrl: string | undefined;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					({ request }) => {
						lookupPreviewUrl = request.url;
						return HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						);
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() => {
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-123",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									observability: { enabled: true, head_sampling_rate: 0.5 },
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() => {
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-123",
									preview_id: "preview-id-123",
									preview_name: "test-preview",
									urls: ["https://abc12345.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {
										DEFAULT_VAR: { type: "plain_text", text: "from-defaults" },
										ENVIRONMENT: { type: "plain_text", text: "preview" },
										MY_KV: {
											type: "kv_namespace",
											namespace_id: "preview-kv-id",
										},
									},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler(
				"preview --name test-preview --worker-name override-worker"
			);
			expect(lookupPreviewUrl).toContain(
				"/workers/workers/override-worker/previews/"
			);
			expect(std.out).toContain("Preview: test-preview (new)");
			expect(std.out).toContain(
				"Preview URL: https://test-preview.test-worker.cloudflare.app"
			);
			expect(std.out).toContain(
				"Unique Deployment URL: https://abc12345.test-worker.cloudflare.app"
			);
			expect(std.out).not.toContain("Deployment ID:");
			expect(std.out.indexOf("Preview URL:")).toBeLessThan(
				std.out.indexOf("Unique Deployment URL:")
			);
		});

		describe("when the parent Worker does not exist", () => {
			const { setIsTTY } = useMockIsTTY();

			function mockParentWorkerNotFound() {
				const createWorkerRequests: unknown[] = [];
				msw.use(
					http.get(
						`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
						() =>
							HttpResponse.json(
								{
									success: false,
									result: null,
									errors: [
										{
											code: 10007,
											message: "This Worker does not exist on your account.",
										},
									],
								},
								{ status: 404 }
							)
					),
					http.post(
						`*/accounts/:accountId/workers/workers`,
						async ({ request }) => {
							createWorkerRequests.push(await request.json());
							return HttpResponse.json({
								success: true,
								result: { id: "worker-id-123", name: "test-worker" },
							});
						}
					),
					http.post(
						`*/accounts/:accountId/workers/workers/:workerId/previews`,
						() =>
							HttpResponse.json({
								success: true,
								result: {
									id: "preview-id-provisioned",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview-test-worker.workers.dev"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							})
					),
					http.post(
						`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
						() =>
							HttpResponse.json({
								success: true,
								result: {
									id: "deployment-id-provisioned",
									preview_id: "preview-id-provisioned",
									preview_name: "test-preview",
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							})
					)
				);
				return createWorkerRequests;
			}

			test("creates the parent Worker with Preview URLs enabled, then creates the Preview", async ({
				expect,
			}) => {
				writeWranglerConfig(
					{
						name: "test-worker",
						main: "src/index.ts",
						workers_dev: true,
						previews: {},
					},
					"wrangler.json"
				);
				setIsTTY(false);
				const createWorkerRequests = mockParentWorkerNotFound();

				await runWrangler("preview --name test-preview");

				expect(createWorkerRequests).toEqual([
					{
						name: "test-worker",
						subdomain: {
							enabled: true,
							previews_enabled: true,
						},
					},
				]);
				expect(std.out).toContain(
					`Worker "test-worker" does not exist yet. Would you like to create it for this Preview?`
				);
				expect(std.out).toContain(`Creating new Worker "test-worker"...`);
				expect(std.out).toContain("Preview: test-preview (new)");
			});

			describe.each([
				{
					name: "defaults Preview URLs to workers.dev",
					previewUrls: undefined,
					workersDev: undefined,
					expectedWorkersDev: false,
					expectedPreviewUrls: false,
				},
				{
					name: "defaults Preview URLs to explicit workers.dev",
					previewUrls: undefined,
					workersDev: true,
					expectedWorkersDev: true,
					expectedPreviewUrls: true,
				},
				{
					name: "respects enabled Preview URLs",
					previewUrls: true,
					workersDev: undefined,
					expectedWorkersDev: false,
					expectedPreviewUrls: true,
				},
				{
					name: "respects disabled Preview URLs",
					previewUrls: false,
					workersDev: undefined,
					expectedWorkersDev: false,
					expectedPreviewUrls: false,
				},
			])(
				"$name",
				({
					previewUrls,
					workersDev,
					expectedWorkersDev,
					expectedPreviewUrls,
				}) => {
					test("resolves subdomain settings without applying production triggers", async ({
						expect,
					}) => {
						writeWranglerConfig(
							{
								name: "test-worker",
								main: "src/index.ts",
								preview_urls: previewUrls,
								workers_dev: workersDev,
								route: "example.com/*",
								triggers: { crons: ["0 * * * *"] },
								previews: {},
							},
							"wrangler.json"
						);
						setIsTTY(false);
						const createWorkerRequests = mockParentWorkerNotFound();

						await runWrangler("preview --name test-preview");

						expect(createWorkerRequests).toEqual([
							{
								name: "test-worker",
								subdomain: {
									enabled: expectedWorkersDev,
									previews_enabled: expectedPreviewUrls,
								},
							},
						]);
					});
				}
			);

			test("keeps JSON output parseable when creating the parent Worker", async ({
				expect,
			}) => {
				setIsTTY(false);
				mockParentWorkerNotFound();

				await runWrangler("preview --name test-preview --json");

				expect(JSON.parse(std.out)).toMatchObject({
					preview: { id: "preview-id-provisioned" },
					deployment: { id: "deployment-id-provisioned" },
				});
			});

			test("aborts without creating the parent Worker when the user declines", async ({
				expect,
			}) => {
				setIsTTY(true);
				const createWorkerRequests = mockParentWorkerNotFound();
				mockConfirm({
					text: `Worker "test-worker" does not exist yet. Would you like to create it for this Preview?`,
					result: false,
				});

				await expect(
					runWrangler("preview --name test-preview")
				).rejects.toThrowErrorMatchingInlineSnapshot(
					`[Error: Cannot create a Preview because the Worker "test-worker" does not exist.]`
				);

				expect(createWorkerRequests).toEqual([]);
			});
		});

		test("requires Preview-safe replacements for production bindings", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					kv_namespaces: [{ binding: "IMPORTANT_BINDING", id: "kv-id-123" }],
				})
			);

			let thrown: unknown;
			try {
				await runWrangler("preview --name test-preview");
			} catch (error) {
				thrown = error;
			}

			expect(thrown).toBeInstanceOf(Error);
			expect((thrown as Error).message).toContain("IMPORTANT_BINDING");
			expect((thrown as Error).message).toContain('"id": "<REPLACE_ME>"');
			expect((thrown as Error).message).not.toContain("kv-id-123");
			expect((thrown as Error).message).toMatch(
				/}\n\nReplace each <REPLACE_ME> placeholder with a Preview-safe value\. Do not use production resources unless you intend for this Preview to access them\.$/
			);
			expect(std.warn).not.toContain(
				"Replace each <REPLACE_ME> placeholder with a Preview-safe value. Do not use production resources unless you intend for this Preview to access them."
			);
		});

		test("returns the suggested Preview configuration as JSON", async ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "src/index.ts",
					kv_namespaces: [
						{ binding: "SESSIONS", id: "production-sessions-kv-id" },
					],
				},
				"wrangler.json"
			);

			await expect(
				runWrangler("preview --name test-preview --json")
			).rejects.toThrow("missing a previews block");

			expect(JSON.parse(std.out)).toEqual({
				error: "Your Wrangler configuration is missing a previews block",
				suggested_config: {
					previews: {
						kv_namespaces: [{ binding: "SESSIONS", id: "<REPLACE_ME>" }],
					},
				},
				messages: [
					"Replace each <REPLACE_ME> placeholder with a Preview-safe value. Do not use production resources unless you intend for this Preview to access them.",
				],
			});
			expect(std.warn).toBe("");
			expect(std.err).toBe("");
		});

		test.for([
			{
				name: "Durable Objects",
				config: {
					durable_objects: {
						bindings: [{ name: "DO", class_name: "ProductionDO" }],
					},
				},
				warning: "This Worker uses Durable Objects.",
			},
			{
				name: "Containers",
				config: {
					containers: [
						{
							class_name: "ContainerDO",
							image: "registry.cloudflare.com/account/image:latest",
						},
					],
					durable_objects: {
						bindings: [{ name: "CONTAINER", class_name: "ContainerDO" }],
					},
				},
				warning: "This Worker uses Containers.",
			},
		])(
			"uses blocking lead-in with generated Preview configuration for $name",
			async ({ config, warning }, { expect }) => {
				writeWranglerConfig(
					{
						name: "test-worker",
						main: "src/index.ts",
						kv_namespaces: [{ binding: "KV", id: "production-kv" }],
						...config,
					},
					"wrangler.json"
				);

				await expect(
					runWrangler(
						"preview --name test-preview --config wrangler.json --ignore-base-config"
					)
				).rejects.toThrow("needs a `previews` block to run this command");

				expect(std.warn).toContain(warning);
				std.getAndClearOut();

				await expect(
					runWrangler(
						"preview --name test-preview --config wrangler.json --ignore-base-config --json"
					)
				).rejects.toThrow("missing a previews block");

				const jsonError = JSON.parse(std.out) as {
					messages: string[];
				};
				expect(jsonError.messages).toEqual(
					expect.arrayContaining([expect.stringContaining(warning)])
				);
			}
		);

		test("emits one combined unsupported-settings warning", async ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "src/index.ts",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "production-workflow",
							class_name: "Workflow",
						},
					],
					services: [{ binding: "SERVICE", service: "production-service" }],
					kv_namespaces: [{ binding: "KV", id: "production-kv" }],
					queues: {
						producers: [{ binding: "QUEUE", queue: "production-queue" }],
						consumers: [{ queue: "production-queue" }],
					},
					triggers: { crons: ["0 * * * *"] },
				},
				"wrangler.json"
			);
			const warn = vi.spyOn(logger, "warn");

			await expect(runWrangler("preview --name test-preview")).rejects.toThrow(
				"missing a `previews` block"
			);

			const warning = std.warn.replace(/\s+/g, " ");
			expect(warning).toContain(
				"These settings have limitations in Worker Previews: Service Bindings, Workflows, Queue consumers, Cron triggers."
			);
			expect(warning).toContain(
				"Wrangler did not add them automatically. Review the limitations, then decide how you want to configure them for your Preview."
			);
			expect(
				warning.match(/These settings have limitations in Worker Previews/g)
			).toHaveLength(1);
			const conversionWarnings = warn.mock.calls
				.map(([message]) => message)
				.filter(
					(message) =>
						typeof message === "string" &&
						message.startsWith(
							"These settings have limitations in Worker Previews"
						)
				);
			expect(conversionWarnings).toHaveLength(1);
		});

		test("should not warn about top-level bindings when they are present in local previews config", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					kv_namespaces: [{ binding: "IMPORTANT_BINDING", id: "kv-id-123" }],
					previews: {
						kv_namespaces: [
							{ binding: "IMPORTANT_BINDING", id: "preview-kv-id" },
						],
					},
				})
			);

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-no-warning",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-no-warning",
								preview_id: "preview-id-no-warning",
								preview_name: "test-preview",
								urls: ["https://nowarn123.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: {},
								created_on: new Date().toISOString(),
							},
						})
				),
				http.get(`*/accounts/:accountId/workers/workers/:workerId`, () =>
					HttpResponse.json({
						success: true,
						result: {
							previews_base_config: {},
						},
					})
				)
			);

			await runWrangler("preview --name test-preview");

			expect(std.warn).not.toContain("IMPORTANT_BINDING");
		});

		test("should use flagship bindings from local previews config", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					flagship: [{ binding: "FLAGS", app_id: "production-app-id" }],
					previews: {
						flagship: [{ binding: "FLAGS", app_id: "preview-app-id" }],
					},
				})
			);

			let deploymentRequestBody:
				| {
						env?: Record<string, { type: string; app_id?: string }>;
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-flagship",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-flagship",
								preview_id: "preview-id-flagship",
								preview_name: "test-preview",
								urls: ["https://flags123.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: deploymentRequestBody?.env ?? {},
								created_on: new Date().toISOString(),
							},
						});
					}
				)
			);

			await runWrangler("preview --name test-preview");

			expect(deploymentRequestBody?.env?.FLAGS).toMatchObject({
				type: "flagship",
				app_id: "preview-app-id",
			});
			expect(deploymentRequestBody?.env?.FLAGS).not.toMatchObject({
				app_id: "production-app-id",
			});
			expect(std.warn).not.toContain("FLAGS");
		});

		test("should use ai_search bindings from local previews config", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					ai_search: [
						{ binding: "SEARCH", instance_name: "production-instance" },
					],
					ai_search_namespaces: [
						{ binding: "AI_SEARCH", namespace: "production-ns" },
					],
					previews: {
						ai_search: [
							{ binding: "SEARCH", instance_name: "preview-instance" },
						],
						ai_search_namespaces: [
							{ binding: "AI_SEARCH", namespace: "preview-ns" },
						],
					},
				})
			);

			let deploymentRequestBody:
				| {
						env?: Record<
							string,
							{
								type: string;
								instance_name?: string;
								namespace?: string;
							}
						>;
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-ai-search",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-ai-search",
								preview_id: "preview-id-ai-search",
								preview_name: "test-preview",
								urls: ["https://aisearch123.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: deploymentRequestBody?.env ?? {},
								created_on: new Date().toISOString(),
							},
						});
					}
				)
			);

			await runWrangler("preview --name test-preview");

			expect(deploymentRequestBody?.env?.SEARCH).toMatchObject({
				type: "ai_search",
				instance_name: "preview-instance",
			});
			expect(deploymentRequestBody?.env?.SEARCH).not.toMatchObject({
				instance_name: "production-instance",
			});
			expect(deploymentRequestBody?.env?.AI_SEARCH).toMatchObject({
				type: "ai_search_namespace",
				namespace: "preview-ns",
			});
			expect(deploymentRequestBody?.env?.AI_SEARCH).not.toMatchObject({
				namespace: "production-ns",
			});
			expect(std.warn).not.toContain("SEARCH");
			expect(std.warn).not.toContain("AI_SEARCH");
		});

		test("should upload secrets from a JSON --secrets-file as secret_text bindings", async ({
			expect,
		}) => {
			writeFileSync(
				"secrets.json",
				JSON.stringify({ SECRET_A: "value-a", SECRET_B: "value-b" })
			);

			let deploymentRequestBody:
				| {
						env?: Record<string, { type: string; text?: string }>;
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-secrets",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-secrets",
								preview_id: "preview-id-secrets",
								preview_name: "test-preview",
								urls: ["https://secrets123.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: deploymentRequestBody?.env ?? {},
								created_on: new Date().toISOString(),
							},
						});
					}
				)
			);

			await runWrangler(
				"preview --name test-preview --secrets-file secrets.json"
			);

			expect(deploymentRequestBody?.env?.SECRET_A).toEqual({
				type: "secret_text",
				text: "value-a",
			});
			expect(deploymentRequestBody?.env?.SECRET_B).toEqual({
				type: "secret_text",
				text: "value-b",
			});
			// Bindings from the previews config are still included alongside secrets
			expect(deploymentRequestBody?.env?.ENVIRONMENT).toEqual({
				type: "plain_text",
				text: "preview",
			});
			// Secret values must never be logged
			expect(std.out).not.toContain("value-a");
			expect(std.out).not.toContain("value-b");
		});

		test("should fail on a bad --secrets-file before creating the preview or uploading assets", async ({
			expect,
		}) => {
			let previewApiCalled = false;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() => {
						previewApiCalled = true;
						return HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						);
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() => {
						previewApiCalled = true;
						return HttpResponse.json({ success: true, result: {} });
					}
				)
			);

			await expect(
				runWrangler(
					"preview --name test-preview --secrets-file does-not-exist.json"
				)
			).rejects.toThrow();
			expect(previewApiCalled).toBe(false);
		});

		test("should upload --var values as plain_text bindings, overriding config vars but not secrets", async ({
			expect,
		}) => {
			writeFileSync("secrets.json", JSON.stringify({ SHARED: "from-secrets" }));

			let deploymentRequestBody:
				| {
						env?: Record<string, { type: string; text?: string }>;
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-vars",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-vars",
								preview_id: "preview-id-vars",
								preview_name: "test-preview",
								urls: ["https://vars123.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: deploymentRequestBody?.env ?? {},
								created_on: new Date().toISOString(),
							},
						});
					}
				)
			);

			await runWrangler(
				"preview --name test-preview --secrets-file secrets.json " +
					"--var API_URL:https://api.example.com --var ENVIRONMENT:overridden --var SHARED:from-var"
			);

			expect(deploymentRequestBody?.env?.API_URL).toEqual({
				type: "plain_text",
				text: "https://api.example.com",
			});
			// CLI vars override same-named vars from the previews config
			expect(deploymentRequestBody?.env?.ENVIRONMENT).toEqual({
				type: "plain_text",
				text: "overridden",
			});
			// Secrets take precedence over CLI vars with the same name
			expect(deploymentRequestBody?.env?.SHARED).toEqual({
				type: "secret_text",
				text: "from-secrets",
			});
		});

		test("should not warn about top-level bindings that were supplied via --var or --secrets-file", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					vars: { API_URL: "https://prod.example.com", API_TOKEN: "token" },
					previews: {},
				})
			);
			writeFileSync("secrets.json", JSON.stringify({ API_TOKEN: "cli-token" }));

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-cli-bindings",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-cli-bindings",
								preview_id: "preview-id-cli-bindings",
								preview_name: "test-preview",
								urls: ["https://clibindings.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: {},
								created_on: new Date().toISOString(),
							},
						})
				)
			);

			await runWrangler(
				"preview --name test-preview --var API_URL:https://preview.example.com --secrets-file secrets.json"
			);

			expect(std.warn).not.toContain("API_URL");
			expect(std.warn).not.toContain("API_TOKEN");
		});

		test("should redact secret values from --json output even if the API echoes them back", async ({
			expect,
		}) => {
			writeFileSync("secrets.json", JSON.stringify({ SECRET_A: "value-a" }));

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-json-redact",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						const body = (await readPreviewDeploymentRequest(request)) as {
							env?: Record<string, unknown>;
						};
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-json-redact",
								preview_id: "preview-id-json-redact",
								preview_name: "test-preview",
								urls: ["https://jsonredact.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: body.env ?? {},
								created_on: new Date().toISOString(),
							},
						});
					}
				)
			);

			await runWrangler(
				"preview --name test-preview --secrets-file secrets.json --json"
			);

			expect(std.out).not.toContain("value-a");
			const output = JSON.parse(std.out) as {
				deployment: {
					env: Record<string, { type: string; text?: string }>;
				};
			};
			expect(output.deployment.env.SECRET_A).toEqual({ type: "secret_text" });
			// Non-secret bindings are unaffected
			expect(output.deployment.env.ENVIRONMENT).toEqual({
				type: "plain_text",
				text: "preview",
			});
		});

		test("should expand a .env format --secrets-file as secret_text bindings", async ({
			expect,
		}) => {
			vi.stubEnv("CI_SECRET", "process-secret");
			vi.stubEnv("SECRET_B", "");
			writeFileSync(
				".env.preview",
				"SECRET_A=${CI_SECRET}\nSECRET_B=file-value\nSECRET_C=pa\\$word\n"
			);

			let deploymentRequestBody:
				| {
						env?: Record<string, { type: string; text?: string }>;
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-dotenv-secrets",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-dotenv-secrets",
								preview_id: "preview-id-dotenv-secrets",
								preview_name: "test-preview",
								urls: ["https://dotenv123.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: deploymentRequestBody?.env ?? {},
								created_on: new Date().toISOString(),
							},
						});
					}
				)
			);

			await runWrangler(
				"preview --name test-preview --secrets-file .env.preview"
			);

			expect(deploymentRequestBody?.env?.SECRET_A).toEqual({
				type: "secret_text",
				text: "process-secret",
			});
			expect(deploymentRequestBody?.env?.SECRET_B).toEqual({
				type: "secret_text",
				text: "",
			});
			expect(deploymentRequestBody?.env?.SECRET_C).toEqual({
				type: "secret_text",
				text: "pa$word",
			});
		});

		test("should keep secrets that a new deployment of an existing Preview does not set", async ({
			expect,
		}) => {
			writeFileSync(
				"secrets.json",
				JSON.stringify({ ROTATED_SECRET: "new-value" })
			);
			const preview = {
				id: "preview-id-keep-secrets",
				name: "test-preview",
				slug: "test-preview",
				urls: ["https://test-preview.test-worker.cloudflare.app"],
				worker_name: "test-worker",
				created_on: new Date().toISOString(),
			};
			let deploymentRequestBody:
				| { env?: Record<string, { type: string; text?: string }> }
				| undefined;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() => HttpResponse.json({ success: true, result: preview })
				),
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments/latest`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-latest",
								preview_id: preview.id,
								preview_name: preview.name,
								env: {
									KEPT_SECRET: { type: "secret_text" },
									ROTATED_SECRET: { type: "secret_text" },
									CLI_VAR: { type: "secret_text" },
									ENVIRONMENT: { type: "secret_text" },
									OLD_VAR: { type: "plain_text", text: "old" },
								},
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-keep-secrets",
								preview_id: preview.id,
								preview_name: preview.name,
								urls: ["https://keep123.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: {},
								created_on: new Date().toISOString(),
							},
						});
					}
				)
			);

			await runWrangler(
				"preview --name test-preview --secrets-file secrets.json --var CLI_VAR:from-cli"
			);

			expect(deploymentRequestBody?.env).toEqual({
				KEPT_SECRET: { type: "inherit" },
				// Values supplied by this deployment replace the existing secret
				ROTATED_SECRET: { type: "secret_text", text: "new-value" },
				CLI_VAR: { type: "plain_text", text: "from-cli" },
				ENVIRONMENT: { type: "plain_text", text: "preview" },
				MY_KV: { type: "kv_namespace", namespace_id: "preview-kv-id" },
			});
		});

		test("should not warn about inheritable top-level bindings missing from previews", async ({
			expect,
		}) => {
			mkdirSync("public", { recursive: true });
			writeFileSync("public/index.html", "<h1>Hello</h1>");
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					assets: {
						binding: "ASSETS",
						directory: "public",
					},
					previews: {},
				})
			);

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-assets",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/scripts/:workerId/assets-upload-session`,
					() =>
						HttpResponse.json({
							success: true,
							result: { buckets: [], jwt: "assets-jwt-from-session" },
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-assets",
								preview_id: "preview-id-assets",
								preview_name: "test-preview",
								urls: ["https://assets123.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: {},
								created_on: new Date().toISOString(),
							},
						})
				),
				http.get(`*/accounts/:accountId/workers/workers/:workerId`, () =>
					HttpResponse.json({
						success: true,
						result: {
							previews_base_config: {},
						},
					})
				)
			);

			await runWrangler("preview --name test-preview");

			expect(std.warn).not.toContain(
				"These bindings are configured for your production Worker but not for Previews:"
			);
			expect(std.warn).not.toContain("ASSETS");
		});

		test("should output preview and deployment JSON for wrangler-action when the Preview API omits the Worker name", async ({
			expect,
		}) => {
			const outputFile = "./output.json";
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-json",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-json",
									preview_id: "preview-id-json",
									preview_name: "test-preview",
									urls: ["https://json123.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				)
			);

			await runWrangler(
				"preview --name test-preview --worker-name override-worker --json",
				{
					...process.env,
					WRANGLER_OUTPUT_FILE_PATH: outputFile,
				}
			);

			expect(std.out).toContain('"preview"');
			expect(std.out).toContain('"deployment"');
			expect(std.out).toContain('"id": "preview-id-json"');
			expect(std.out).toContain('"id": "deployment-id-json"');

			const outputEntries = readFileSync(outputFile, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line)) as OutputEntry[];

			expect(outputEntries).toContainEqual(
				expect.objectContaining({
					type: "preview",
					version: 1,
					worker_name: "override-worker",
					preview_id: "preview-id-json",
					preview_name: "test-preview",
					preview_slug: "test-preview",
					preview_urls: ["https://test-preview.test-worker.cloudflare.app"],
					deployment_id: "deployment-id-json",
					deployment_urls: ["https://json123.test-worker.cloudflare.app"],
				})
			);
		});

		test("should build correctly when using a redirected config", async ({
			expect,
		}) => {
			mkdirSync("src/lib", { recursive: true });
			mkdirSync("dist", { recursive: true });
			writeFileSync(
				"src/lib/message.ts",
				'export const MESSAGE = "redirected-message";'
			);
			writeFileSync(
				"src/index.ts",
				'do { } while (false); import { MESSAGE } from "#lib/message"; export default { fetch() { return new Response(MESSAGE); } };'
			);
			writeFileSync(
				"tsconfig.json",
				JSON.stringify({
					compilerOptions: {
						baseUrl: ".",
						paths: {
							"#lib/*": ["src/lib/*"],
						},
					},
				})
			);
			writeWranglerConfig(
				{
					name: "test-worker",
					main: "./src/index.ts",
					previews: {},
				},
				"./wrangler.json"
			);
			writeRedirectedWranglerConfig(
				{
					name: "test-worker",
					main: "../src/index.ts",
					userConfigPath: "./wrangler.json",
					previews: {},
				},
				"./dist/wrangler.json"
			);

			let deploymentRequestBody:
				| {
						main_module?: string;
						modules?: PreviewDeploymentModulePart[];
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-redirected",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-redirected",
								preview_id: "preview-id-redirected",
								preview_name: "test-preview",
								urls: ["https://redirected123.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: {},
								created_on: new Date().toISOString(),
							},
						});
					}
				)
			);

			await runWrangler("preview --name test-preview");

			const mainModule = deploymentRequestBody?.modules?.find(
				(module) => module.name === deploymentRequestBody?.main_module
			);
			const code = decodeModuleContent(mainModule);

			expect(code).toContain("redirected-message");
		});

		test("should include dist/server chunks when using a vite no-bundle redirected config", async ({
			expect,
		}) => {
			mkdirSync("dist/server/chunks", { recursive: true });
			mkdirSync("dist/client", { recursive: true });
			mkdirSync(".wrangler/deploy", { recursive: true });
			writeFileSync(
				"dist/server/entry.mjs",
				'import { MESSAGE } from "./chunks/chunk.mjs"; export default { fetch() { return new Response(MESSAGE); } };'
			);
			writeFileSync(
				"dist/server/chunks/chunk.mjs",
				'export const MESSAGE = "chunk-message";'
			);
			writeFileSync(
				"wrangler.jsonc",
				JSON.stringify({
					name: "entry-worker",
					main: "./src/index.ts",
					compatibility_date: "2025-01-01",
				})
			);
			writeFileSync(
				"dist/server/wrangler.json",
				JSON.stringify({
					configPath: "/Users/cina/src/github/example/project/wrangler.jsonc",
					userConfigPath:
						"/Users/cina/src/github/example/project/wrangler.jsonc",
					topLevelName: "entry-worker",
					definedEnvironments: [],
					compatibility_date: "2025-01-01",
					compatibility_flags: ["nodejs_compat"],
					rules: [{ type: "ESModule", globs: ["**/*.mjs"] }],
					name: "entry-worker",
					main: "entry.mjs",
					previews: {},
					triggers: {},
					assets: { binding: "ASSETS", directory: "../client" },
					vars: {},
					durable_objects: { bindings: [] },
					workflows: [],
					migrations: [],
					kv_namespaces: [],
					cloudchamber: {},
					send_email: [],
					queues: { producers: [], consumers: [] },
					r2_buckets: [],
					d1_databases: [],
					vectorize: [],
					ai_search_namespaces: [],
					ai_search: [],
					hyperdrive: [],
					services: [],
					analytics_engine_datasets: [],
					dispatch_namespaces: [],
					mtls_certificates: [],
					images: { binding: "IMAGES" },
					pipelines: [],
					secrets_store_secrets: [],
					unsafe_hello_world: [],
					worker_loaders: [],
					ratelimits: [],
					vpc_services: [],
					logfwdr: { bindings: [] },
					observability: { enabled: true },
					python_modules: { exclude: ["**/*.pyc"] },
					dev: {
						ip: "localhost",
						local_protocol: "http",
						upstream_protocol: "http",
						enable_containers: true,
						generate_types: false,
					},
					no_bundle: true,
				})
			);
			writeFileSync(
				".wrangler/deploy/config.json",
				JSON.stringify({
					configPath: "../../dist/server/wrangler.json",
					auxiliaryWorkers: [],
					prerenderWorkerConfigPath:
						"../../dist/server/.prerender/wrangler.json",
				})
			);

			let deploymentRequestBody:
				| {
						main_module?: string;
						modules?: PreviewDeploymentModulePart[];
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/scripts/:workerId/assets-upload-session`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								buckets: [],
								jwt: "assets-jwt-from-session",
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-vite-nobundle",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.entry-worker.cloudflare.app"],
								worker_name: "entry-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-vite-nobundle",
								preview_id: "preview-id-vite-nobundle",
								preview_name: "test-preview",
								urls: ["https://vite-nobundle.entry-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: {},
								created_on: new Date().toISOString(),
							},
						});
					}
				)
			);

			await runWrangler("preview --name test-preview");

			expect(deploymentRequestBody?.main_module).toBe("entry.mjs");
			expect(deploymentRequestBody?.modules).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ name: "chunks/chunk.mjs" }),
				])
			);
		});

		test("should show existing preview status for existing preview", async ({
			expect,
		}) => {
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() => {
						return HttpResponse.json({
							success: true,
							result: {
								id: "existing-preview-id",
								name: "test-preview",
								slug: "test-preview",
								urls: [
									"https://one.test-worker.cloudflare.app",
									"https://two.test-worker.cloudflare.app",
								],
								worker_name: "test-worker",
								observability: { enabled: true },
								created_on: new Date().toISOString(),
							},
						});
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() => {
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-456",
									preview_id: "existing-preview-id",
									preview_name: "test-preview",
									urls: [
										"https://dep-one.test-worker.cloudflare.app",
										"https://dep-two.test-worker.cloudflare.app",
									],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler("preview --name test-preview");
			expect(std.out).toContain("Preview: test-preview (updated)");
			expect(std.out).toContain("Preview URLs:");
			expect(std.out).toContain("  https://one.test-worker.cloudflare.app");
			expect(std.out).toContain("  https://two.test-worker.cloudflare.app");
			expect(std.out).not.toContain("Deployment ID:");
			expect(std.out).toContain("Unique Deployment URLs:");
			expect(std.out).toContain("  https://dep-one.test-worker.cloudflare.app");
			expect(std.out).toContain("  https://dep-two.test-worker.cloudflare.app");
			expect(std.out).not.toContain(NO_ACTIVE_PREVIEW_URLS_MESSAGE);
		});

		test.for<{
			name: string;
			previewUrls: string[];
			deploymentUrls: string[];
			shouldShowGuidance: boolean;
		}>([
			{
				name: "both URL arrays are empty",
				previewUrls: [],
				deploymentUrls: [],
				shouldShowGuidance: true,
			},
			{
				name: "the Preview URL array is active",
				previewUrls: ["https://empty-urls-preview.test-worker.workers.dev"],
				deploymentUrls: [],
				shouldShowGuidance: false,
			},
			{
				name: "the deployment URL array is active",
				previewUrls: [],
				deploymentUrls: [
					"https://deployment-id-empty-urls.test-worker.workers.dev",
				],
				shouldShowGuidance: false,
			},
		])("handles URL guidance when $name", async (testCase, { expect }) => {
			writeWranglerConfig(
				{
					main: "src/index.ts",
					previews: {},
					routes: [
						{
							pattern: "previews.example.com",
							custom_domain: true,
							enabled: false,
							previews_enabled: true,
						},
					],
				},
				"wrangler.json"
			);
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-empty-urls",
									name: "empty-urls-preview",
									slug: "empty-urls-preview",
									urls: testCase.previewUrls,
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-empty-urls",
									preview_id: "preview-id-empty-urls",
									preview_name: "empty-urls-preview",
									urls: testCase.deploymentUrls,
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				)
			);

			await runWrangler("preview --name empty-urls-preview");

			if (!testCase.shouldShowGuidance) {
				expect(std.out).not.toContain(NO_ACTIVE_PREVIEW_URLS_MESSAGE);
				return;
			}

			const summaryLines = stripVTControlCharacters(std.out)
				.split("\n")
				.filter(
					(line) => line.startsWith("Preview") || line.startsWith("Deployment")
				);
			expect(summaryLines).toEqual(["Preview: empty-urls-preview (new)"]);
			expect(std.out).toContain(NO_ACTIVE_PREVIEW_URLS_MESSAGE);
			expect(std.out).toContain('"preview_urls": true');
		});

		function mockPreviewUrls(previewUrls: string[], deploymentUrls: string[]) {
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-custom-domain",
									name: "custom-domain-preview",
									slug: "custom-domain-preview",
									urls: previewUrls,
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-custom-domain",
									preview_id: "preview-id-custom-domain",
									preview_name: "custom-domain-preview",
									urls: deploymentUrls,
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				)
			);
		}

		test.for<{
			name: string;
			routePattern?: string;
			previewUrls: string[];
			deploymentUrls: string[];
			shouldWarn: boolean;
		}>([
			{
				name: "workers.dev URLs are active but custom-domain URLs are missing",
				previewUrls: ["https://custom-domain-preview.test-worker.workers.dev"],
				deploymentUrls: [
					"https://deployment-id-custom-domain.test-worker.workers.dev",
				],
				shouldWarn: true,
			},
			{
				name: "the Preview URL array has a custom-domain URL",
				previewUrls: ["https://custom-domain-preview.app.example.com"],
				deploymentUrls: [
					"https://deployment-id-custom-domain.test-worker.workers.dev",
				],
				shouldWarn: false,
			},
			{
				name: "the deployment URL array has a custom-domain URL",
				previewUrls: ["https://custom-domain-preview.test-worker.workers.dev"],
				deploymentUrls: ["https://deployment-id-custom-domain.app.example.com"],
				shouldWarn: false,
			},
			{
				name: "a configured IDN custom domain matches a punycoded Preview URL",
				routePattern: "bücher.example.com",
				previewUrls: [
					"https://custom-domain-preview.xn--bcher-kva.example.com",
				],
				deploymentUrls: [],
				shouldWarn: false,
			},
		])(
			"handles custom-domain Preview URL guidance when $name",
			async (testCase, { expect }) => {
				writeWranglerConfig(
					{
						main: "src/index.ts",
						previews: {},
						routes: [
							{
								pattern: testCase.routePattern ?? "app.example.com",
								custom_domain: true,
								previews_enabled: true,
							},
						],
					},
					"wrangler.json"
				);
				mockPreviewUrls(testCase.previewUrls, testCase.deploymentUrls);

				await runWrangler("preview --name custom-domain-preview");

				expect(std.out).not.toContain(NO_ACTIVE_PREVIEW_URLS_MESSAGE);
				if (testCase.shouldWarn) {
					expect(std.warn).toContain(
						"Custom domain Preview URLs are configured, but none are active for this Preview. If you enabled Preview URLs after your last deployment, run `wrangler deploy` once to publish the custom domain Preview route, then run `wrangler preview` again. If you already deployed with that setting, the custom domain may still be provisioning."
					);
				} else {
					expect(std.warn).not.toContain(
						"Custom domain Preview URLs are configured"
					);
				}
			}
		);

		test("should use the URL-encoded preview name as the Preview identifier in path params", async ({
			expect,
		}) => {
			let lookupPreviewUrl: string | undefined;
			let createDeploymentUrl: string | undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					({ request }) => {
						lookupPreviewUrl = request.url;
						return HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						);
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-direct-name",
									name: "Feature Branch/One",
									slug: "feature-branch-one",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					({ request }) => {
						createDeploymentUrl = request.url;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-direct-name",
									preview_id: "preview-id-direct-name",
									preview_name: "Feature Branch/One",
									urls: ["https://direct123.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler(
				'preview --name "Feature Branch/One" --worker-name test-worker'
			);

			expect(lookupPreviewUrl).toContain("/previews/Feature%20Branch%2FOne");
			expect(createDeploymentUrl).toContain(
				"/previews/preview-id-direct-name/deployments"
			);
		});

		test("should work without previews_base_config", async ({ expect }) => {
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-789",
									name: "no-defaults-preview",
									slug: "no-defaults-preview",
									urls: [
										"https://no-defaults-preview.test-worker.cloudflare.app",
									],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-789",
									preview_id: "preview-id-789",
									preview_name: "no-defaults-preview",
									urls: ["https://ghi12345.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {
										ENVIRONMENT: { type: "plain_text", text: "preview" },
										MY_KV: {
											type: "kv_namespace",
											namespace_id: "preview-kv-id",
										},
									},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				)
			);
			await runWrangler("preview --name no-defaults-preview");
			expect(std.out).toContain("Preview: no-defaults-preview (new)");
			expect(std.out).toContain(
				"Unique Deployment URL: https://ghi12345.test-worker.cloudflare.app"
			);
		});

		test("should show compact success output when observability is configured", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					previews: {
						observability: { enabled: true, head_sampling_rate: 1.0 },
					},
				})
			);
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-obs",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									observability: { enabled: true, head_sampling_rate: 1.0 },
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-obs",
									preview_id: "preview-id-obs",
									preview_name: "test-preview",
									urls: ["https://obs12345.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				)
			);
			await runWrangler("preview --name test-preview");
			expect(std.out).toContain("Preview: test-preview (new)");
			expect(std.out).toContain(
				"Unique Deployment URL: https://obs12345.test-worker.cloudflare.app"
			);
		});

		test("should include previews tail_consumers in the preview resource request", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					previews: {
						tail_consumers: [{ service: "tail-worker" }],
					},
				})
			);

			let createPreviewRequestBody:
				| {
						name?: string;
						tail_consumers?: Array<{ service: string; environment?: string }>;
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					async ({ request }) => {
						createPreviewRequestBody =
							(await request.json()) as typeof createPreviewRequestBody;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-tail-consumers",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									tail_consumers: [{ name: "tail-worker" }],
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-tail-consumers",
									preview_id: "preview-id-tail-consumers",
									preview_name: "test-preview",
									urls: ["https://tail123.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				)
			);

			await runWrangler("preview --name test-preview");

			expect(createPreviewRequestBody?.tail_consumers).toEqual([
				{ name: "tail-worker" },
			]);
		});

		test("should include version settings in the deployment request", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				`import { WorkerEntrypoint } from "cloudflare:workers";
				export class CachedBackend extends WorkerEntrypoint { fetch() { return new Response("cached"); } }
				export class UnCachedBackend extends WorkerEntrypoint { fetch() { return new Response("uncached"); } }
				export class EcommerceAgent { fetch() { return new Response("agent"); } }
				export default { fetch() { return new Response("default"); } };`
			);
			const configuredExports = {
				default: { type: "worker", cache: { enabled: false } },
				CachedBackend: {
					type: "worker",
					cache: { enabled: true },
				},
				UnCachedBackend: { type: "worker", cache: { enabled: false } },
				EcommerceAgent: {
					type: "durable-object",
					storage: "sqlite",
					container: "ecommerce-agent",
				},
			};
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					previews: {},
					containers: [
						{
							name: "ecommerce-agent",
							image: "registry.cloudflare.com/some-account-id/test:latest",
						},
					],
					exports: configuredExports,
				})
			);

			let deploymentRequestBody:
				| {
						compatibility_date?: string;
						exports?: Record<string, unknown>;
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-compat",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;

						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-compat",
									preview_id: "preview-id-compat",
									preview_name: "test-preview",
									urls: ["https://compat12345.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);
			await runWrangler("preview --name test-preview");
			expect(deploymentRequestBody?.compatibility_date).toBe("2025-01-01");
			expect(deploymentRequestBody?.exports).toEqual({
				...configuredExports,
				EcommerceAgent: { type: "durable-object", storage: "sqlite" },
			});
			expect(std.out).toContain(
				"Unique Deployment URL: https://compat12345.test-worker.cloudflare.app"
			);
		});

		test("should pass ignore_base_config query param when creating a Preview with --ignore-base-config", async ({
			expect,
		}) => {
			let createPreviewUrl: string | undefined;
			let createDeploymentUrl: string | undefined;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					({ request }) => {
						createPreviewUrl = request.url;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-ignore",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					({ request }) => {
						createDeploymentUrl = request.url;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-ignore",
									preview_id: "preview-id-ignore",
									preview_name: "test-preview",
									urls: ["https://ignore12345.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);
			await runWrangler("preview --name test-preview --ignore-base-config");
			expect(createPreviewUrl).toContain("?ignore_base_config=true");
			expect(createDeploymentUrl).not.toContain("ignore_base_config");
		});

		test("should include assets payload for deployment when assets are configured", async ({
			expect,
		}) => {
			mkdirSync("public", { recursive: true });
			writeFileSync("public/index.html", "<h1>Hello</h1>");
			writeFileSync("public/_headers", "/\n  Cache-Control: max-age=3600");
			writeFileSync("public/_redirects", "/old /new 301");
			const writeAssetsConfig = (base_path?: string) => {
				writeFileSync(
					"wrangler.json",
					JSON.stringify({
						name: "test-worker",
						main: "src/index.ts",
						compatibility_date: "2025-01-01",
						assets: {
							directory: "public",
							run_worker_first: true,
							...(base_path === undefined ? {} : { base_path }),
						},
						previews: {},
					})
				);
			};
			writeAssetsConfig("/subpath");
			const deploymentRequestBodies: Array<Record<string, unknown>> = [];
			let uploadSessionUrl: string | undefined;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-assets",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/scripts/:workerId/assets-upload-session`,
					async ({ request }) => {
						uploadSessionUrl = request.url;
						const body = (await request.json()) as { manifest?: unknown };
						expect(body.manifest).toBeDefined();
						return HttpResponse.json({
							success: true,
							result: { buckets: [], jwt: "assets-jwt-from-session" },
						});
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBodies.push(
							(await readPreviewDeploymentRequest(request)) as Record<
								string,
								unknown
							>
						);
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-assets",
									preview_id: "preview-id-assets",
									preview_name: "test-preview",
									urls: ["https://assets123.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);
			await runWrangler("preview --name test-preview");
			const deploymentRequestBody = deploymentRequestBodies.at(-1);
			expect(uploadSessionUrl).toContain(
				"/workers/scripts/test-worker/assets-upload-session"
			);
			expect(deploymentRequestBody?.assets).toMatchObject({
				jwt: "assets-jwt-from-session",
				config: { base_path: "/subpath", run_worker_first: true },
			});
			expect(deploymentRequestBody?.main_module).toBeDefined();
			expect(Array.isArray(deploymentRequestBody?.modules)).toBe(true);
			// No assets binding configured, so no env entry should be emitted
			const env = deploymentRequestBody?.env as
				| Record<string, { type: string }>
				| undefined;
			const assetsEntries = Object.values(env ?? {}).filter(
				(b) => b.type === "assets"
			);
			expect(assetsEntries).toHaveLength(0);

			writeAssetsConfig();
			await runWrangler("preview --name test-preview");
			expect(deploymentRequestBodies.at(-1)?.assets).not.toHaveProperty(
				"config.base_path"
			);
		});

		test("should keep stdout to the JSON payload when uploading assets with --json", async ({
			expect,
		}) => {
			mkdirSync("public", { recursive: true });
			writeFileSync("public/index.html", "<h1>Hello</h1>");
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					assets: { directory: "public" },
					previews: {},
				})
			);
			let deploymentRequestBody: Record<string, unknown> | undefined;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-assets",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/scripts/:workerId/assets-upload-session`,
					async ({ request }) => {
						const { manifest } = (await request.json()) as {
							manifest: Record<string, { hash: string; size: number }>;
						};
						return HttpResponse.json({
							success: true,
							result: {
								buckets: [Object.values(manifest).map(({ hash }) => hash)],
								jwt: "assets-jwt-from-session",
							},
						});
					}
				),
				http.post(`*/accounts/:accountId/workers/assets/upload`, () =>
					HttpResponse.json(
						{
							success: true,
							result: { jwt: "assets-completion-jwt" },
						},
						{ status: 201 }
					)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = await readPreviewDeploymentRequest(request);
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-assets",
									preview_id: "preview-id-assets",
									preview_name: "test-preview",
									urls: ["https://assets123.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler("preview --name test-preview --json");

			expect(deploymentRequestBody?.assets).toMatchObject({
				jwt: "assets-completion-jwt",
			});
			// console.info writes to stdout too, so anything logged there would
			// corrupt the payload for whoever parses it.
			expect(std.info).toBe("");
			expect(JSON.parse(std.out)).toMatchObject({
				preview: { urls: ["https://test-preview.test-worker.cloudflare.app"] },
				deployment: { urls: ["https://assets123.test-worker.cloudflare.app"] },
			});
		});

		test("should keep stdout to the JSON payload when the asset upload session is retried with --json", async ({
			expect,
		}) => {
			mkdirSync("public", { recursive: true });
			writeFileSync("public/index.html", "<h1>Hello</h1>");
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					assets: { directory: "public" },
					previews: {},
				})
			);
			let uploadSessionAttempts = 0;
			let deploymentRequestBody: Record<string, unknown> | undefined;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-assets",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/scripts/:workerId/assets-upload-session`,
					async ({ request }) => {
						uploadSessionAttempts++;
						if (uploadSessionAttempts === 1) {
							return HttpResponse.json(
								{
									success: false,
									result: null,
									errors: [{ code: 10013, message: "service unavailable" }],
								},
								{ status: 503, headers: { "Retry-After": "0" } }
							);
						}
						const { manifest } = (await request.json()) as {
							manifest: Record<string, { hash: string; size: number }>;
						};
						return HttpResponse.json({
							success: true,
							result: {
								buckets: [Object.values(manifest).map(({ hash }) => hash)],
								jwt: "assets-jwt-from-session",
							},
						});
					}
				),
				http.post(`*/accounts/:accountId/workers/assets/upload`, () =>
					HttpResponse.json(
						{
							success: true,
							result: { jwt: "assets-completion-jwt" },
						},
						{ status: 201 }
					)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = await readPreviewDeploymentRequest(request);
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-assets",
									preview_id: "preview-id-assets",
									preview_name: "test-preview",
									urls: ["https://assets123.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler("preview --name test-preview --json");

			expect(uploadSessionAttempts).toBe(2);
			expect(deploymentRequestBody?.assets).toMatchObject({
				jwt: "assets-completion-jwt",
			});
			// The retry's `Retry-After` notice is logged with `info`, which would
			// corrupt the payload on stdout.
			expect(std.info).toBe("");
			expect(JSON.parse(std.out)).toMatchObject({
				preview: { urls: ["https://test-preview.test-worker.cloudflare.app"] },
				deployment: { urls: ["https://assets123.test-worker.cloudflare.app"] },
			});
		});

		test("should include the assets binding in env using the configured binding name", async ({
			expect,
		}) => {
			mkdirSync("public", { recursive: true });
			writeFileSync("public/index.html", "<h1>Hello</h1>");
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					assets: { directory: "public", binding: "MY_ASSETS" },
					previews: {},
				})
			);
			let deploymentRequestBody: Record<string, unknown> | undefined;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-custom-binding",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/scripts/:workerId/assets-upload-session`,
					() =>
						HttpResponse.json({
							success: true,
							result: { buckets: [], jwt: "assets-jwt-from-session" },
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as Record<string, unknown>;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-custom-binding",
									preview_id: "preview-id-custom-binding",
									preview_name: "test-preview",
									urls: ["https://custom-bind.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);
			await runWrangler("preview --name test-preview");
			expect(deploymentRequestBody?.env).toMatchObject({
				MY_ASSETS: { type: "assets" },
			});
			expect(deploymentRequestBody?.env).not.toHaveProperty("ASSETS");
		});

		test("should include containers in deployment metadata and create a preview-scoped container application", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				"export class MyContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
			);
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					previews: {
						durable_objects: {
							bindings: [{ name: "MY_CONTAINER", class_name: "MyContainer" }],
						},
						containers: [
							{
								class_name: "MyContainer",
								image: "registry.cloudflare.com/some-account-id/test:latest",
							},
						],
					},
				})
			);
			vi.spyOn(user, "getScopes").mockReturnValue(["containers:write"]);
			let deploymentRequestBody: Record<string, unknown> | undefined;
			let createdApplication: Record<string, unknown> | undefined;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-containers",
									name: "feature/my-branch",
									slug: "feature-my-branch",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as Record<string, unknown>;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-containers",
									preview_id: "preview-id-containers",
									preview_name: "feature/my-branch",
									urls: ["https://containers.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {
										MY_CONTAINER: {
											type: "durable_object_namespace",
											class_name: "MyContainer",
											namespace_id: "preview-do-ns-id",
										},
									},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				),
				http.get("*/me", () =>
					HttpResponse.json({
						success: true,
						result: {
							external_account_id: "some-account-id",
							limits: { disk_mb_per_deployment: 2000 },
						},
					})
				),
				http.get("*/applications", () =>
					HttpResponse.json({ success: true, result: [] })
				),
				http.post("*/applications", async ({ request }) => {
					createdApplication = (await request.json()) as Record<
						string,
						unknown
					>;
					return HttpResponse.json({
						success: true,
						result: { id: "app-id", ...createdApplication },
					});
				})
			);
			await runWrangler("preview --name feature/my-branch");
			expect(deploymentRequestBody?.containers).toEqual([
				{ class_name: "MyContainer" },
			]);
			expect(createdApplication).toMatchObject({
				name: "test-worker_feature-my-branch_MyContainer",
				durable_objects: { namespace_id: "preview-do-ns-id" },
			});
		});

		test("should name applications from the resolved worker name", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				"export class MyContainer { fetch() { return new Response('ok'); } } export class OtherContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
			);
			// No top-level `name`: the worker name arrives via --worker-name, and
			// the generated application name must use it.
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					previews: {
						durable_objects: {
							bindings: [
								{ name: "MY_CONTAINER", class_name: "MyContainer" },
								{ name: "OTHER_CONTAINER", class_name: "OtherContainer" },
							],
						},
						containers: [
							{
								class_name: "MyContainer",
								image: "registry.cloudflare.com/some-account-id/test:latest",
							},
							{
								class_name: "OtherContainer",
								image: "registry.cloudflare.com/some-account-id/test:latest",
							},
						],
					},
				})
			);
			vi.spyOn(user, "getScopes").mockReturnValue(["containers:write"]);
			const createdApplications: Record<string, unknown>[] = [];
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-containers",
									name: "feature/my-branch",
									slug: "feature-my-branch",
									urls: ["https://test-preview.cli-worker.cloudflare.app"],
									worker_name: "cli-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-containers",
									preview_id: "preview-id-containers",
									preview_name: "feature/my-branch",
									urls: ["https://containers.cli-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {
										MY_CONTAINER: {
											type: "durable_object_namespace",
											class_name: "MyContainer",
											namespace_id: "preview-do-ns-id",
										},
										OTHER_CONTAINER: {
											type: "durable_object_namespace",
											class_name: "OtherContainer",
											namespace_id: "other-do-ns-id",
										},
									},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.get("*/me", () =>
					HttpResponse.json({
						success: true,
						result: {
							external_account_id: "some-account-id",
							limits: { disk_mb_per_deployment: 2000 },
						},
					})
				),
				http.get("*/applications", () =>
					HttpResponse.json({ success: true, result: [] })
				),
				http.post("*/applications", async ({ request }) => {
					const application = (await request.json()) as Record<string, unknown>;
					createdApplications.push(application);
					return HttpResponse.json({
						success: true,
						result: { id: "app-id", ...application },
					});
				})
			);
			await runWrangler(
				"preview --name feature/my-branch --worker-name cli-worker"
			);
			expect(createdApplications.map((a) => a.name)).toEqual([
				"cli-worker_feature-my-branch_MyContainer",
				"cli-worker_feature-my-branch_OtherContainer",
			]);
		});

		test.for([
			{
				label: "the top-level config when the preview sets none",
				previewOverrides: {},
				expected: { logs: { enabled: true } },
			},
			{
				label: "the preview config, which wins over the top-level one",
				previewOverrides: { observability: { enabled: false } },
				expected: undefined,
			},
		])(
			"should take container observability from $label",
			async ({ previewOverrides, expected }, { expect }) => {
				writeFileSync(
					"src/index.ts",
					"export class MyContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
				);
				writeFileSync(
					"wrangler.json",
					JSON.stringify({
						name: "cli-worker",
						main: "src/index.ts",
						compatibility_date: "2025-01-01",
						observability: { enabled: true },
						previews: {
							...previewOverrides,
							durable_objects: {
								bindings: [{ name: "MY_CONTAINER", class_name: "MyContainer" }],
							},
							containers: [
								{
									class_name: "MyContainer",
									image: "registry.cloudflare.com/some-account-id/test:latest",
								},
							],
						},
					})
				);
				vi.spyOn(user, "getScopes").mockReturnValue(["containers:write"]);
				const createdApplications: Record<string, unknown>[] = [];
				msw.use(
					http.get(
						`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
						() =>
							HttpResponse.json(
								{
									success: false,
									result: null,
									errors: [{ code: 10025, message: "Preview not found" }],
								},
								{ status: 404 }
							)
					),
					http.post(
						`*/accounts/:accountId/workers/workers/:workerId/previews`,
						() =>
							HttpResponse.json(
								{
									success: true,
									result: {
										id: "preview-id-containers",
										name: "feature/my-branch",
										slug: "feature-my-branch",
										urls: ["https://test-preview.cli-worker.cloudflare.app"],
										worker_name: "cli-worker",
										created_on: new Date().toISOString(),
									},
								},
								{ status: 201 }
							)
					),
					http.post(
						`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
						() =>
							HttpResponse.json(
								{
									success: true,
									result: {
										id: "deployment-id-containers",
										preview_id: "preview-id-containers",
										preview_name: "feature/my-branch",
										urls: ["https://containers.cli-worker.cloudflare.app"],
										compatibility_date: "2025-01-01",
										env: {
											MY_CONTAINER: {
												type: "durable_object_namespace",
												class_name: "MyContainer",
												namespace_id: "preview-do-ns-id",
											},
										},
										created_on: new Date().toISOString(),
									},
								},
								{ status: 201 }
							)
					),
					http.get("*/me", () =>
						HttpResponse.json({
							success: true,
							result: {
								external_account_id: "some-account-id",
								limits: { disk_mb_per_deployment: 2000 },
							},
						})
					),
					http.get("*/applications", () =>
						HttpResponse.json({ success: true, result: [] })
					),
					http.post("*/applications", async ({ request }) => {
						const application = (await request.json()) as Record<
							string,
							unknown
						>;
						createdApplications.push(application);
						return HttpResponse.json({
							success: true,
							result: { id: "app-id", ...application },
						});
					})
				);
				await runWrangler("preview --name feature/my-branch");
				expect(createdApplications).toHaveLength(1);
				expect(createdApplications[0]?.observability).toEqual(expected);
			}
		);

		// `migrations` and `exports` are mutually exclusive, so each declaration
		// path needs its own config.
		test.for([
			{
				label: "migrations",
				declaration: {
					migrations: [{ tag: "v1", new_sqlite_classes: ["MyContainer"] }],
				},
			},
			{
				label: "exports",
				declaration: {
					containers: [
						{
							name: "production-container",
							image: "registry.cloudflare.com/some-account-id/test:latest",
						},
					],
					exports: {
						MyContainer: {
							type: "durable-object",
							storage: "sqlite",
							container: "production-container",
						},
					},
				},
			},
		])(
			"should deploy containers for a Durable Object declared by $label with no preview binding",
			async ({ declaration }, { expect }) => {
				writeFileSync(
					"src/index.ts",
					"export class MyContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
				);
				// `MyContainer` is not bound under `previews.durable_objects`. It is
				// still implemented by this script and reachable over `ctx.exports`,
				// so it owns a container application.
				writeFileSync(
					"wrangler.json",
					JSON.stringify({
						name: "test-worker",
						main: "src/index.ts",
						compatibility_date: "2025-01-01",
						...declaration,
						previews: {
							containers: [
								{
									class_name: "MyContainer",
									image: "registry.cloudflare.com/some-account-id/test:latest",
								},
							],
						},
					})
				);
				vi.spyOn(user, "getScopes").mockReturnValue(["containers:write"]);
				const createdApplications: Record<string, unknown>[] = [];
				let deploymentRequest: Record<string, unknown> = {};
				msw.use(
					http.get(
						`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
						() =>
							HttpResponse.json(
								{
									success: false,
									result: null,
									errors: [{ code: 10025, message: "Preview not found" }],
								},
								{ status: 404 }
							)
					),
					http.post(
						`*/accounts/:accountId/workers/workers/:workerId/previews`,
						() =>
							HttpResponse.json(
								{
									success: true,
									result: {
										id: "preview-id-ctx-exports",
										name: "test-preview",
										slug: "test-preview",
										urls: ["https://test-preview.test-worker.cloudflare.app"],
										worker_name: "test-worker",
										created_on: new Date().toISOString(),
									},
								},
								{ status: 201 }
							)
					),
					http.post(
						`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
						async ({ request }) => {
							deploymentRequest = (await readPreviewDeploymentRequest(
								request
							)) as Record<string, unknown>;
							return HttpResponse.json(
								{
									success: true,
									result: {
										id: "deployment-id-ctx-exports",
										preview_id: "preview-id-ctx-exports",
										preview_name: "test-preview",
										urls: ["https://test-preview.test-worker.cloudflare.app"],
										compatibility_date: "2025-01-01",
										created_on: new Date().toISOString(),
									},
								},
								{ status: 201 }
							);
						}
					),
					http.get("*/me", () =>
						HttpResponse.json({
							success: true,
							result: {
								external_account_id: "some-account-id",
								limits: { disk_mb_per_deployment: 2000 },
							},
						})
					),
					http.get("*/applications", () =>
						HttpResponse.json({ success: true, result: [] })
					),
					http.post("*/applications", async ({ request }) => {
						const application = (await request.json()) as Record<
							string,
							unknown
						>;
						createdApplications.push(application);
						return HttpResponse.json({
							success: true,
							result: { id: "app-id", ...application },
						});
					}),
					// The class is unbound, so its namespace is not in the deployment
					// response and has to be resolved from the namespaces list. The
					// parent Worker's own namespace shares both the class name and the
					// `script`, so only the preview id tells them apart.
					http.get(
						"*/accounts/:accountId/workers/durable_objects/namespaces",
						() =>
							HttpResponse.json({
								success: true,
								result: [
									{
										id: "parent-do-ns-id",
										class: "MyContainer",
										name: "test-worker_MyContainer",
										script: "test-worker",
										useSqlite: true,
									},
									{
										id: "preview-do-ns-id",
										class: "MyContainer",
										name: "test-worker_test-preview_MyContainer",
										script: "test-worker",
										useSqlite: true,
										preview: {
											id: "preview-id-ctx-exports",
											slug: "test-preview",
											name: "test-preview",
										},
									},
								],
							})
					)
				);
				await runWrangler("preview --name test-preview");
				expect(createdApplications.map((a) => a.name)).toEqual([
					"test-worker_test-preview_MyContainer",
				]);
				// The deployment must also declare the class as container-backed, or
				// the runtime will not populate `ctx.container` on it.
				expect(deploymentRequest.containers).toEqual([
					{ class_name: "MyContainer" },
				]);
				if ("exports" in declaration) {
					expect(deploymentRequest.exports).toEqual({
						MyContainer: { type: "durable-object", storage: "sqlite" },
					});
				}
			}
		);

		test("should keep --json output parseable while deploying containers", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				"export class MyContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
			);
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					previews: {
						durable_objects: {
							bindings: [{ name: "MY_CONTAINER", class_name: "MyContainer" }],
						},
						containers: [
							{
								class_name: "MyContainer",
								image: "registry.cloudflare.com/some-account-id/test:latest",
							},
						],
					},
				})
			);
			vi.spyOn(user, "getScopes").mockReturnValue(["containers:write"]);
			let createdApplication: Record<string, unknown> | undefined;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-json-containers",
									name: "feature/my-branch",
									slug: "feature-my-branch",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-json-containers",
									preview_id: "preview-id-json-containers",
									preview_name: "feature/my-branch",
									urls: ["https://containers.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {
										MY_CONTAINER: {
											type: "durable_object_namespace",
											class_name: "MyContainer",
											namespace_id: "preview-do-ns-id",
										},
									},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.get("*/me", () =>
					HttpResponse.json({
						success: true,
						result: {
							external_account_id: "some-account-id",
							limits: { disk_mb_per_deployment: 2000 },
						},
					})
				),
				http.get("*/applications", () =>
					HttpResponse.json({ success: true, result: [] })
				),
				http.post("*/applications", async ({ request }) => {
					createdApplication = (await request.json()) as Record<
						string,
						unknown
					>;
					return HttpResponse.json({
						success: true,
						result: { id: "app-id", ...createdApplication },
					});
				})
			);
			// The container progress output reaches stdout through logRaw rather
			// than console.log, so it has to be captured from the stream.
			const stdoutWrite = vi
				.spyOn(streams.stdout, "write")
				.mockImplementation(() => true);
			await runWrangler("preview --name feature/my-branch --json");

			// The container application is still created, so the quiet path
			// suppresses output without skipping work.
			expect(createdApplication).toMatchObject({
				name: "test-worker_feature-my-branch_MyContainer",
			});
			expect(stdoutWrite).not.toHaveBeenCalled();
			const parsed = JSON.parse(std.out) as {
				preview: { id: string };
				deployment: { id: string };
			};
			expect(parsed.preview.id).toBe("preview-id-json-containers");
			expect(parsed.deployment.id).toBe("deployment-id-json-containers");
		});

		// A class may be bound both locally and cross-script. Container options are
		// resolved by finding the first binding with a matching class name, so a
		// cross-script binding listed first used to make the container fail as
		// though another Worker owned it.
		test("should resolve a container whose class is also bound cross-script earlier in the config", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				"export class MyContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
			);
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					previews: {
						durable_objects: {
							bindings: [
								{
									name: "FOREIGN_CONTAINER",
									class_name: "MyContainer",
									script_name: "owner-worker",
								},
								{ name: "MY_CONTAINER", class_name: "MyContainer" },
							],
						},
						containers: [
							{
								class_name: "MyContainer",
								image: "registry.cloudflare.com/some-account-id/test:latest",
							},
						],
					},
				})
			);
			vi.spyOn(user, "getScopes").mockReturnValue(["containers:write"]);
			let createdApplication: Record<string, unknown> | undefined;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-containers",
									name: "feature/my-branch",
									slug: "feature-my-branch",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-containers",
									preview_id: "preview-id-containers",
									preview_name: "feature/my-branch",
									urls: ["https://containers.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {
										FOREIGN_CONTAINER: {
											type: "durable_object_namespace",
											class_name: "MyContainer",
											namespace_id: "other-worker-do-ns-id",
											script_name: "owner-worker",
										},
										MY_CONTAINER: {
											type: "durable_object_namespace",
											class_name: "MyContainer",
											namespace_id: "preview-do-ns-id",
										},
									},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.get("*/me", () =>
					HttpResponse.json({
						success: true,
						result: {
							external_account_id: "some-account-id",
							limits: { disk_mb_per_deployment: 2000 },
						},
					})
				),
				http.get("*/applications", () =>
					HttpResponse.json({ success: true, result: [] })
				),
				http.post("*/applications", async ({ request }) => {
					createdApplication = (await request.json()) as Record<
						string,
						unknown
					>;
					return HttpResponse.json({
						success: true,
						result: { id: "app-id", ...createdApplication },
					});
				})
			);

			await runWrangler("preview --name feature/my-branch");

			expect(createdApplication).toMatchObject({
				name: "test-worker_feature-my-branch_MyContainer",
				durable_objects: { namespace_id: "preview-do-ns-id" },
			});
		});

		test("should not propagate top-level containers into the preview deployment", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				"export class MyContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
			);
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					durable_objects: {
						bindings: [{ name: "MY_CONTAINER", class_name: "MyContainer" }],
					},
					migrations: [{ tag: "v1", new_sqlite_classes: ["MyContainer"] }],
					containers: [
						{
							class_name: "MyContainer",
							image: "registry.cloudflare.com/some-account-id/test:latest",
						},
					],
					previews: {
						durable_objects: {
							bindings: [{ name: "MY_CONTAINER", class_name: "MyContainer" }],
						},
					},
				})
			);
			let deploymentRequestBody: Record<string, unknown> | undefined;
			let listApplicationsCalls = 0;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-no-inherit",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as Record<string, unknown>;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-no-inherit",
									preview_id: "preview-id-no-inherit",
									preview_name: "test-preview",
									urls: ["https://noinherit.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {
										MY_CONTAINER: {
											type: "durable_object_namespace",
											class_name: "MyContainer",
											namespace_id: "preview-do-ns-id",
										},
									},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				),
				http.get("*/applications", () => {
					listApplicationsCalls++;
					return HttpResponse.json({ success: true, result: [] });
				})
			);
			await runWrangler("preview --name test-preview");
			expect(deploymentRequestBody).not.toHaveProperty("containers");
			expect(listApplicationsCalls).toBe(0);
		});

		test("should omit containers from deployment when none are configured", async ({
			expect,
		}) => {
			let deploymentRequestBody: Record<string, unknown> | undefined;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-no-containers",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as Record<string, unknown>;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-no-containers",
									preview_id: "preview-id-no-containers",
									preview_name: "test-preview",
									urls: ["https://nocontainers.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);
			await runWrangler("preview --name test-preview");
			expect(deploymentRequestBody).toBeDefined();
			expect(deploymentRequestBody).not.toHaveProperty("containers");
		});

		test.for(["owner-worker", "test-worker"])(
			"should exclude containers whose DO binding targets deployed Worker %s",
			async (scriptName, { expect }) => {
				writeFileSync(
					"src/index.ts",
					"export default { fetch() { return new Response('ok'); } };"
				);
				writeFileSync(
					"wrangler.json",
					JSON.stringify({
						name: "test-worker",
						main: "src/index.ts",
						compatibility_date: "2025-01-01",
						previews: {
							durable_objects: {
								bindings: [
									{
										name: "EXTERNAL_CONTAINER",
										class_name: "ExternalContainer",
										script_name: scriptName,
									},
								],
							},
							containers: [
								{
									class_name: "ExternalContainer",
									image:
										"registry.cloudflare.com/some-account-id/external:latest",
								},
							],
						},
					})
				);
				let deploymentRequestBody: Record<string, unknown> | undefined;
				let createApplicationCalls = 0;
				msw.use(
					http.get(
						`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
						() =>
							HttpResponse.json(
								{
									success: false,
									result: null,
									errors: [{ code: 10025, message: "Preview not found" }],
								},
								{ status: 404 }
							)
					),
					http.post(
						`*/accounts/:accountId/workers/workers/:workerId/previews`,
						() =>
							HttpResponse.json(
								{
									success: true,
									result: {
										id: "preview-id-cross-script",
										name: "test-preview",
										slug: "test-preview",
										urls: ["https://test-preview.test-worker.cloudflare.app"],
										worker_name: "test-worker",
										created_on: new Date().toISOString(),
									},
								},
								{ status: 201 }
							)
					),
					http.post(
						`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
						async ({ request }) => {
							deploymentRequestBody = (await readPreviewDeploymentRequest(
								request
							)) as Record<string, unknown>;
							return HttpResponse.json(
								{
									success: true,
									result: {
										id: "deployment-id-cross-script",
										preview_id: "preview-id-cross-script",
										preview_name: "test-preview",
										urls: ["https://crossscript.test-worker.cloudflare.app"],
										compatibility_date: "2025-01-01",
										env: {},
										created_on: new Date().toISOString(),
									},
								},
								{ status: 201 }
							);
						}
					),
					http.post("*/applications", () => {
						createApplicationCalls++;
						return HttpResponse.json({
							success: true,
							result: { id: "app-id" },
						});
					})
				);
				await runWrangler("preview --name test-preview");
				expect(deploymentRequestBody).toMatchObject({
					env: {
						EXTERNAL_CONTAINER: {
							type: "durable_object_namespace",
							class_name: "ExternalContainer",
							script_name: scriptName,
						},
					},
				});
				expect(deploymentRequestBody).not.toHaveProperty("containers");
				expect(createApplicationCalls).toBe(0);
			}
		);

		test("should fail before creating the preview deployment when a container's class_name matches no Durable Object class", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				"export class MyContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
			);
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					previews: {
						durable_objects: {
							bindings: [{ name: "MY_CONTAINER", class_name: "MyContainer" }],
						},
						// Typo: no migration, export, or preview binding declares
						// "MyContainerTypo", so this entry resolves to nothing.
						containers: [
							{
								class_name: "MyContainerTypo",
								image: "registry.cloudflare.com/some-account-id/test:latest",
							},
						],
					},
				})
			);
			let createDeploymentCalls = 0;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-unmatched-class",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() => {
						createDeploymentCalls++;
						return HttpResponse.json(
							{ success: true, result: {} },
							{ status: 201 }
						);
					}
				)
			);

			let errorMessage = "";
			try {
				await runWrangler("preview --name test-preview");
			} catch (e) {
				errorMessage = (e as Error).message;
			}
			expect(errorMessage).toContain(
				'The container class_name "MyContainerTypo" in "previews.containers" does not match any Durable Object class in your wrangler.json file.'
			);
			expect(errorMessage).toContain(
				'Declare the class in "migrations" or "exports", or bind it under "previews.durable_objects".'
			);
			expect(createDeploymentCalls).toBe(0);
		});

		test("should fail before creating the preview deployment when a container omits class_name", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				"export class MyContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
			);
			// A Durable Object may name its container instead of the other way
			// around, but that reference resolves against the top level
			// `containers` array, so it cannot reach a preview container.
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					containers: [
						{
							name: "my-container",
							image: "registry.cloudflare.com/some-account-id/test:latest",
						},
					],
					exports: {
						MyContainer: {
							type: "durable-object",
							storage: "sqlite",
							container: "my-container",
						},
					},
					previews: {
						containers: [
							{
								image: "registry.cloudflare.com/some-account-id/test:latest",
							},
						],
					},
				})
			);
			let createDeploymentCalls = 0;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-missing-class-name",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() => {
						createDeploymentCalls++;
						return HttpResponse.json(
							{ success: true, result: {} },
							{ status: 201 }
						);
					}
				)
			);

			let errorMessage = "";
			try {
				await runWrangler("preview --name test-preview");
			} catch (e) {
				errorMessage = (e as Error).message;
			}
			expect(errorMessage).toContain(
				'A container entry in "previews.containers" is missing "class_name".'
			);
			expect(createDeploymentCalls).toBe(0);
		});

		test("should throw a UserError when no Durable Object namespace can be found for a container's class", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				"export class MyContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
			);
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					previews: {
						durable_objects: {
							bindings: [{ name: "MY_CONTAINER", class_name: "MyContainer" }],
						},
						containers: [
							{
								class_name: "MyContainer",
								image: "registry.cloudflare.com/some-account-id/test:latest",
							},
						],
					},
				})
			);
			vi.spyOn(user, "getScopes").mockReturnValue(["containers:write"]);
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-missing-ns",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-missing-ns",
									preview_id: "preview-id-missing-ns",
									preview_name: "test-preview",
									urls: ["https://missingns.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.get("*/me", () =>
					HttpResponse.json({
						success: true,
						result: {
							external_account_id: "some-account-id",
							limits: { disk_mb_per_deployment: 2000 },
						},
					})
				),
				// The only namespace for this class belongs to a different preview,
				// so the fallback must reject it rather than attach the container to
				// another preview's storage.
				http.get(
					"*/accounts/:accountId/workers/durable_objects/namespaces",
					() =>
						HttpResponse.json({
							success: true,
							result: [
								{
									id: "other-preview-do-ns-id",
									class: "MyContainer",
									name: "test-worker_other-preview_MyContainer",
									script: "test-worker",
									useSqlite: true,
									preview: {
										id: "some-other-preview-id",
										slug: "other-preview",
										name: "other-preview",
									},
								},
							],
						})
				)
			);
			await expect(runWrangler("preview --name test-preview")).rejects.toThrow(
				/no Durable Object namespace was found for class "MyContainer" in preview "test-preview"/
			);
		});

		test("should fail before creating the preview deployment when a container's image belongs to a different account", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				"export class MyContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
			);
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					previews: {
						durable_objects: {
							bindings: [{ name: "MY_CONTAINER", class_name: "MyContainer" }],
						},
						containers: [
							{
								class_name: "MyContainer",
								image:
									"registry.cloudflare.com/ffffffffffffffffffffffffffffffff/test:latest",
							},
						],
					},
				})
			);
			vi.spyOn(user, "getScopes").mockReturnValue(["containers:write"]);
			let createDeploymentCalls = 0;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-bad-account",
									name: "test-preview",
									slug: "test-preview",
									urls: [],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() => {
						createDeploymentCalls++;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-bad-account",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);
			await expect(runWrangler("preview --name test-preview")).rejects.toThrow(
				/does not belong to your account/
			);
			// Creating the (empty) Preview resource itself is harmless. The
			// deployment is what actually goes live and would advertise
			// container-backed DO classes, so it must never be created for a
			// config that fails container validation.
			expect(createDeploymentCalls).toBe(0);
		});

		test("should fail before creating the preview deployment when Docker cannot be launched for a container built from a Dockerfile", async ({
			expect,
		}) => {
			vi.stubEnv("WRANGLER_DOCKER_BIN", "/usr/bin/bad-docker-path");
			writeFileSync(
				"src/index.ts",
				"export class MyContainer { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
			);
			writeFileSync("Dockerfile", "FROM scratch");
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					previews: {
						durable_objects: {
							bindings: [{ name: "MY_CONTAINER", class_name: "MyContainer" }],
						},
						containers: [
							{
								class_name: "MyContainer",
								image: "./Dockerfile",
							},
						],
					},
				})
			);
			vi.spyOn(user, "getScopes").mockReturnValue(["containers:write"]);
			let createDeploymentCalls = 0;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-no-docker",
									name: "test-preview",
									slug: "test-preview",
									urls: [],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					() => {
						createDeploymentCalls++;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-no-docker",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);
			let errorMessage = "";
			try {
				await runWrangler("preview --name test-preview");
			} catch (e) {
				errorMessage = (e as Error).message;
			}
			expect(errorMessage).not.toBe("");
			expect(errorMessage).toContain(
				"The Docker CLI is needed to build the configured image before creating a preview but could not be launched."
			);
			expect(errorMessage).toContain(
				'set "image" to a prebuilt registry image instead of a Dockerfile path'
			);
			expect(createDeploymentCalls).toBe(0);
		});

		test("should fail before creating the preview deployment when the API token lacks the containers scope", async ({
			expect,
		}) => {
			writeContainerPreviewConfig();
			// The other container tests grant `containers:write`. Withholding it is
			// the point of this one: applying containers checks the scope too, but
			// not until the deployment is already live.
			vi.spyOn(user, "getScopes").mockReturnValue(["workers:write"]);
			const onCreateDeployment = vi.fn();
			mockContainerPreview({
				previewId: "preview-id-no-scope",
				onCreateDeployment,
			});
			await expect(runWrangler("preview --name test-preview")).rejects.toThrow(
				/You need 'containers:write'/
			);
			expect(onCreateDeployment).not.toHaveBeenCalled();
		});

		test("should warn that the preview is live when its containers fail to deploy, and still surface the error", async ({
			expect,
		}) => {
			writeContainerPreviewConfig();
			vi.spyOn(user, "getScopes").mockReturnValue(["containers:write"]);
			mockContainerPreview({
				previewId: "preview-id-app-fails",
				deploymentEnv: {
					MY_CONTAINER: {
						type: "durable_object_namespace",
						class_name: "MyContainer",
						namespace_id: "preview-do-ns-id",
					},
				},
			});
			msw.use(
				http.get("*/me", () =>
					HttpResponse.json({
						success: true,
						result: {
							external_account_id: "some-account-id",
							limits: { disk_mb_per_deployment: 2000 },
						},
					})
				),
				http.get("*/applications", () =>
					HttpResponse.json({ success: true, result: [] })
				),
				http.post("*/applications", () =>
					HttpResponse.json(
						{
							success: false,
							result: null,
							errors: [{ code: 2000, message: "internal" }],
						},
						{ status: 500 }
					)
				)
			);
			// The deployment is already live once the container apply fails, so the
			// warning has to say so. The underlying error must still propagate, or
			// the command would exit 0 on a half-built preview.
			await expect(runWrangler("preview --name test-preview")).rejects.toThrow(
				/Error creating application/
			);
			// `logger.warn` wraps at 100 columns, so compare on collapsed
			// whitespace rather than the wrapped form.
			expect(std.warn.replace(/\s+/g, " ")).toContain(
				'The preview "test-preview" was created, but its containers did not come up.'
			);
		});

		test.for([
			{
				label: "include source maps when upload_source_maps is enabled",
				uploadSourceMaps: true,
				observability: undefined,
				included: true,
			},
			{
				label:
					"include source maps when upload_source_maps is unset and observability is enabled",
				uploadSourceMaps: undefined,
				observability: { enabled: true },
				included: true,
			},
			{
				label:
					"not include source maps when upload_source_maps and observability are unset",
				uploadSourceMaps: undefined,
				observability: undefined,
				included: false,
			},
			{
				label:
					"include source maps when only the Preview enables observability",
				uploadSourceMaps: undefined,
				observability: undefined,
				previewObservability: { enabled: true },
				included: true,
			},
			{
				label:
					"not include source maps when the Preview disables the Worker's observability",
				uploadSourceMaps: undefined,
				observability: { enabled: true },
				previewObservability: { enabled: false },
				included: false,
			},
		])(
			"should $label",
			async (
				{ uploadSourceMaps, observability, previewObservability, included },
				{ expect }
			) => {
				writeFileSync(
					"wrangler.json",
					JSON.stringify({
						name: "test-worker",
						main: "src/index.ts",
						compatibility_date: "2025-01-01",
						upload_source_maps: uploadSourceMaps,
						observability,
						previews: { observability: previewObservability },
					})
				);

				let deploymentRequestBody:
					| (Record<string, unknown> & {
							modules?: PreviewDeploymentModulePart[];
					  })
					| undefined;

				msw.use(
					http.get(
						`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
						() =>
							HttpResponse.json(
								{
									success: false,
									result: null,
									errors: [{ code: 10025, message: "Preview not found" }],
								},
								{ status: 404 }
							)
					),
					http.post(
						`*/accounts/:accountId/workers/workers/:workerId/previews`,
						() =>
							HttpResponse.json(
								{
									success: true,
									result: {
										id: "preview-id-sourcemaps",
										name: "test-preview",
										slug: "test-preview",
										urls: ["https://test-preview.test-worker.cloudflare.app"],
										worker_name: "test-worker",
										created_on: new Date().toISOString(),
									},
								},
								{ status: 201 }
							)
					),
					http.post(
						`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
						async ({ request }) => {
							deploymentRequestBody = (await readPreviewDeploymentRequest(
								request
							)) as typeof deploymentRequestBody;
							return HttpResponse.json(
								{
									success: true,
									result: {
										id: "deployment-id-sourcemaps",
										preview_id: "preview-id-sourcemaps",
										preview_name: "test-preview",
										urls: ["https://sourcemaps123.test-worker.cloudflare.app"],
										compatibility_date: "2025-01-01",
										env: {},
										created_on: new Date().toISOString(),
									},
								},
								{ status: 201 }
							);
						}
					)
				);

				await runWrangler("preview --name test-preview");

				const sourceMap = deploymentRequestBody?.modules?.find((module) =>
					module.name.endsWith(".map")
				);

				if (!included) {
					expect(deploymentRequestBody?.modules).toBeDefined();
					expect(sourceMap).toBeUndefined();
					return;
				}
				expect(sourceMap?.content_type).toBe("application/source-map");
				expect(JSON.parse(decodeModuleContent(sourceMap))).toEqual(
					expect.objectContaining({ version: 3 })
				);
			}
		);

		test("should use previews.define for worker bundling", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				"export default { fetch() { return new Response(PREVIEW_FLAG); } };"
			);
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					define: { PREVIEW_FLAG: '"top-level"' },
					previews: {
						define: { PREVIEW_FLAG: '"preview-value"' },
					},
				})
			);

			let deploymentRequestBody:
				| {
						main_module?: string;
						modules?: PreviewDeploymentModulePart[];
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-define",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-define",
								preview_id: "preview-id-define",
								preview_name: "test-preview",
								urls: ["https://define123.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: {},
								created_on: new Date().toISOString(),
							},
						});
					}
				)
			);

			await runWrangler("preview --name test-preview");

			const mainModule = deploymentRequestBody?.modules?.find(
				(module) => module.name === deploymentRequestBody?.main_module
			);
			const code = decodeModuleContent(mainModule);
			expect(code).toContain("preview-value");
			expect(code).not.toContain("top-level");
		});

		test("should use previews durable_objects for export validation", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				"export class PreviewCounter { fetch() { return new Response('ok'); } } export default { fetch() { return new Response('ok'); } };"
			);
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					durable_objects: {
						bindings: [{ name: "COUNTER", class_name: "MissingCounter" }],
					},
					previews: {
						durable_objects: {
							bindings: [{ name: "COUNTER", class_name: "PreviewCounter" }],
						},
					},
				})
			);

			let deploymentRequestBody:
				| {
						env?: Record<
							string,
							{ type: string; class_name?: string; script_name?: string }
						>;
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-do",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-do",
								preview_id: "preview-id-do",
								preview_name: "test-preview",
								urls: ["https://do123.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: {},
								created_on: new Date().toISOString(),
							},
						});
					}
				)
			);

			await runWrangler("preview --name test-preview");

			expect(deploymentRequestBody?.env?.COUNTER).toMatchObject({
				type: "durable_object_namespace",
				class_name: "PreviewCounter",
			});
			expect(deploymentRequestBody?.env?.COUNTER).not.toMatchObject({
				class_name: "MissingCounter",
			});
		});

		test("should use previews workflows for export validation", async ({
			expect,
		}) => {
			writeFileSync(
				"src/index.ts",
				"export class PreviewWorkflow {} export default { fetch() { return new Response('ok'); } };"
			);
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					workflows: [
						{ binding: "WF", name: "top", class_name: "MissingWorkflow" },
					],
					previews: {
						workflows: [
							{ binding: "WF", name: "preview", class_name: "PreviewWorkflow" },
						],
					},
				})
			);

			let deploymentRequestBody:
				| {
						env?: Record<
							string,
							{ type: string; class_name?: string; workflow_name?: string }
						>;
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json({
							success: true,
							result: {
								id: "preview-id-workflow",
								name: "test-preview",
								slug: "test-preview",
								urls: ["https://test-preview.test-worker.cloudflare.app"],
								worker_name: "test-worker",
								created_on: new Date().toISOString(),
							},
						})
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-workflow",
								preview_id: "preview-id-workflow",
								preview_name: "test-preview",
								urls: ["https://workflow123.test-worker.cloudflare.app"],
								compatibility_date: "2025-01-01",
								env: {},
								created_on: new Date().toISOString(),
							},
						});
					}
				)
			);

			await runWrangler("preview --name test-preview");

			expect(deploymentRequestBody?.env?.WF).toMatchObject({
				type: "workflow",
				class_name: "PreviewWorkflow",
				workflow_name: "preview",
			});
			expect(deploymentRequestBody?.env?.WF).not.toMatchObject({
				class_name: "MissingWorkflow",
				workflow_name: "top",
			});
		});

		test("should include migrations in the deployment request", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					migrations: [
						{ tag: "v1", new_classes: ["Counter"] },
						{
							tag: "v2",
							renamed_classes: [{ from: "Counter", to: "CounterV2" }],
						},
					],
					previews: {},
				})
			);

			let deploymentRequestBody:
				| (Record<string, unknown> & {
						migrations?: {
							new_tag?: string;
							old_tag?: string;
							steps?: unknown[];
						};
				  })
				| undefined;
			let latestDeploymentUrl: string | undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-migrations",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments/latest`,
					({ request }) => {
						latestDeploymentUrl = request.url;
						return HttpResponse.json({
							success: true,
							result: {
								id: "deployment-id-current",
								preview_id: "preview-id-migrations",
								preview_name: "test-preview",
								migration_tag: "v1",
								urls: ["https://current.test-worker.cloudflare.app"],
								created_on: new Date().toISOString(),
							},
						});
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-migrations",
									preview_id: "preview-id-migrations",
									preview_name: "test-preview",
									urls: ["https://mig123.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler("preview --name test-preview");

			expect(latestDeploymentUrl).toContain(
				"/accounts/some-account-id/workers/workers/test-worker/previews/preview-id-migrations/deployments/latest"
			);
			expect(deploymentRequestBody?.migrations).toMatchObject({
				old_tag: "v1",
				new_tag: "v2",
				steps: [{ renamed_classes: [{ from: "Counter", to: "CounterV2" }] }],
			});
		});

		test("should handle first preview deployment when latest deployment is missing", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					migrations: [{ tag: "v1", new_classes: ["Counter"] }],
					previews: {},
				})
			);

			let deploymentRequestBody:
				| (Record<string, unknown> & {
						migrations?: {
							new_tag?: string;
							old_tag?: string;
							steps?: unknown[];
						};
				  })
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-first-migration",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments/latest`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [
									{
										code: 10222,
										message:
											"This Worker has no versions, which means this Worker has no content or versioned settings.",
									},
								],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-first-migration",
									preview_id: "preview-id-first-migration",
									preview_name: "test-preview",
									urls: ["https://first123.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler("preview --name test-preview");

			expect(deploymentRequestBody?.migrations).toMatchObject({
				new_tag: "v1",
				steps: [{ new_classes: ["Counter"] }],
			});
			expect(deploymentRequestBody?.migrations?.old_tag).toBeUndefined();
		});

		test("should include deployment annotations from metadata and args", async ({
			expect,
		}) => {
			vi.stubEnv(
				"CI_PROJECT_URL",
				"https://gitlab.example.com/acme/worker-project.git"
			);
			vi.stubEnv("CI_MERGE_REQUEST_IID", "13");
			vi.stubEnv("CI_MERGE_REQUEST_TITLE", "Add a cool new feature");
			vi.stubEnv("CI_COMMIT_SHA", "abc123def456");

			let deploymentRequestBody:
				| (Record<string, unknown> & {
						annotations?: {
							"workers/commit_sha"?: string;
							"workers/message"?: string;
							"workers/pull_request_number"?: string;
							"workers/pull_request_title"?: string;
							"workers/pull_request_url"?: string;
							"workers/repository_url"?: string;
							"workers/tag"?: string;
						};
				  })
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-annotations",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-annotations",
									preview_id: "preview-id-annotations",
									preview_name: "test-preview",
									urls: ["https://annotations123.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler(
				'preview --name test-preview --tag v1.2.3 --message "preview note"'
			);

			expect(deploymentRequestBody?.annotations).toEqual({
				"workers/commit_sha": "abc123def456",
				"workers/message": "preview note",
				"workers/pull_request_number": "13",
				"workers/pull_request_title": "Add a cool new feature",
				"workers/pull_request_url":
					"https://gitlab.example.com/acme/worker-project/-/merge_requests/13",
				"workers/repository_url":
					"https://gitlab.example.com/acme/worker-project",
				"workers/tag": "v1.2.3",
			});
			expect(std.out).toContain("Pull Request:");
			expect(std.out).toContain(
				"https://gitlab.example.com/acme/worker-project/-/merge_requests/13"
			);
			expect(std.out).not.toContain("repository_url");
			expect(std.out).not.toContain("pull_request_title");
			expect(std.out).not.toContain("Add a cool new feature");
		});

		test("should fall back to HEAD commit metadata for annotations in CI", async ({
			expect,
		}) => {
			vi.stubEnv("CI", "true");
			vi.mocked(childProcess.execSync)
				.mockImplementationOnce(() => Buffer.from("true"))
				.mockImplementationOnce(() => Buffer.from("abc123def456\n"))
				.mockImplementationOnce(() => Buffer.from("true"))
				.mockImplementationOnce(() => Buffer.from("my commit message\n"));

			let deploymentRequestBody:
				| (Record<string, unknown> & {
						annotations?: Record<string, string>;
				  })
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-ci-annotations",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-ci-annotations",
									preview_id: "preview-id-ci-annotations",
									preview_name: "test-preview",
									urls: ["https://ci123.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler("preview --name test-preview");

			expect(deploymentRequestBody?.annotations).toEqual({
				"workers/message": "my commit message",
				"workers/tag": "abc123def456",
			});
			vi.unstubAllEnvs();
		});

		test("should disable placement when previews placement is off", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					placement: { mode: "smart" },
					previews: {
						placement: { mode: "off" },
						observability: {
							enabled: true,
							redact_query_string: true,
						},
						vars: { TOP_LEVEL_PREVIEW: "top-value" },
						kv_namespaces: [{ binding: "TOP_KV", id: "top-kv-id" }],
					},
					env: {
						staging: {},
					},
				})
			);

			let createPreviewRequestBody:
				| {
						observability?: {
							enabled?: boolean;
							redact_query_string?: boolean;
						};
				  }
				| undefined;
			let deploymentRequestBody:
				| {
						compatibility_date?: string;
						placement?: { mode?: string } | null;
						env?: Record<
							string,
							{ type: string; text?: string; namespace_id?: string }
						>;
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					async ({ request }) => {
						createPreviewRequestBody =
							(await request.json()) as typeof createPreviewRequestBody;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-env-inherit",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									observability: { enabled: true },
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-env-inherit",
									preview_id: "preview-id-env-inherit",
									preview_name: "test-preview",
									urls: ["https://env-inherit.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: deploymentRequestBody?.env ?? {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler("preview --env staging --name test-preview");

			expect(createPreviewRequestBody?.observability).toEqual({
				enabled: true,
				redact_query_string: true,
			});
			expect(deploymentRequestBody?.compatibility_date).toBe("2025-01-01");
			expect(deploymentRequestBody?.placement).toBeNull();
			expect(deploymentRequestBody?.env).toMatchObject({
				TOP_LEVEL_PREVIEW: { type: "plain_text", text: "top-value" },
				TOP_KV: { type: "kv_namespace", namespace_id: "top-kv-id" },
			});
		});

		test("should use env-specific previews config instead of top-level previews config", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					limits: { cpu_ms: 100, subrequests: 200 },
					placement: { mode: "smart" },
					previews: {
						observability: { enabled: true },
						vars: { TOP_LEVEL_PREVIEW: "top-value" },
						kv_namespaces: [{ binding: "TOP_KV", id: "top-kv-id" }],
						limits: { cpu_ms: 25, subrequests: 125 },
					},
					env: {
						staging: {
							previews: {
								observability: { enabled: false },
								placement: { mode: "targeted", region: "WEU" },
								vars: { STAGE_PREVIEW: "stage-value" },
								queues: {
									producers: [{ binding: "STAGE_QUEUE", queue: "jobs" }],
								},
								limits: { subrequests: 50 },
							},
						},
					},
				})
			);

			let createPreviewRequestBody:
				| {
						observability?: { enabled?: boolean };
				  }
				| undefined;
			let deploymentRequestBody:
				| {
						compatibility_date?: string;
						limits?: { cpu_ms?: number; subrequests?: number };
						placement?: { mode?: string; region?: string } | null;
						env?: Record<
							string,
							{
								type: string;
								text?: string;
								queue_name?: string;
								namespace_id?: string;
							}
						>;
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					async ({ request }) => {
						createPreviewRequestBody =
							(await request.json()) as typeof createPreviewRequestBody;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-env-override",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									observability: { enabled: false },
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-env-override",
									preview_id: "preview-id-env-override",
									preview_name: "test-preview",
									urls: ["https://env-override.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: deploymentRequestBody?.env ?? {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler("preview --env staging --name test-preview");

			expect(createPreviewRequestBody?.observability).toEqual({
				enabled: false,
			});
			expect(deploymentRequestBody?.compatibility_date).toBe("2025-01-01");
			expect(deploymentRequestBody?.limits).toEqual({ subrequests: 50 });
			expect(deploymentRequestBody?.placement).toEqual({
				mode: "targeted",
				region: "WEU",
			});
			expect(deploymentRequestBody?.env).toMatchObject({
				STAGE_PREVIEW: { type: "plain_text", text: "stage-value" },
				STAGE_QUEUE: { type: "queue", queue_name: "jobs" },
			});
			expect(deploymentRequestBody?.env).not.toHaveProperty(
				"TOP_LEVEL_PREVIEW"
			);
			expect(deploymentRequestBody?.env).not.toHaveProperty("TOP_KV");
		});

		test("should include previews.cache in deployment request, falling back to top-level cache", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					cache: { enabled: true },
					previews: {
						vars: { ENVIRONMENT: "preview" },
					},
				})
			);

			let deploymentRequestBody:
				| {
						cache?: { enabled?: boolean };
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					async () => {
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-cache",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-cache",
									preview_id: "preview-id-cache",
									preview_name: "test-preview",
									urls: ["https://cache.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									cache: deploymentRequestBody?.cache,
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler("preview --name test-preview");

			expect(deploymentRequestBody?.cache).toEqual({ enabled: true });
		});

		test("should prefer previews.cache over top-level cache in deployment request", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					cache: { enabled: true },
					previews: {
						cache: { enabled: false },
					},
				})
			);

			let deploymentRequestBody:
				| {
						cache?: { enabled?: boolean };
				  }
				| undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() =>
						HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					async () => {
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-cache-override",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "test-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					async ({ request }) => {
						deploymentRequestBody = (await readPreviewDeploymentRequest(
							request
						)) as typeof deploymentRequestBody;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-cache-override",
									preview_id: "preview-id-cache-override",
									preview_name: "test-preview",
									urls: ["https://cache-override.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									cache: deploymentRequestBody?.cache,
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler("preview --name test-preview");

			expect(deploymentRequestBody?.cache).toEqual({ enabled: false });
		});

		test("should respect env-specific worker name for preview and deployment requests", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "top-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					env: {
						staging: {
							name: "staging-worker",
							previews: {},
						},
					},
				})
			);

			let getPreviewUrl: string | undefined;
			let createDeploymentUrl: string | undefined;

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					({ request }) => {
						getPreviewUrl = request.url;
						return HttpResponse.json(
							{
								success: false,
								result: null,
								errors: [{ code: 10025, message: "Preview not found" }],
							},
							{ status: 404 }
						);
					}
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews`,
					() =>
						HttpResponse.json(
							{
								success: true,
								result: {
									id: "preview-id-env-worker",
									name: "test-preview",
									slug: "test-preview",
									urls: ["https://test-preview.test-worker.cloudflare.app"],
									worker_name: "staging-worker",
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						)
				),
				http.post(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId/deployments`,
					({ request }) => {
						createDeploymentUrl = request.url;
						return HttpResponse.json(
							{
								success: true,
								result: {
									id: "deployment-id-env-worker",
									preview_id: "preview-id-env-worker",
									preview_name: "test-preview",
									urls: ["https://env-worker.test-worker.cloudflare.app"],
									compatibility_date: "2025-01-01",
									env: {},
									created_on: new Date().toISOString(),
								},
							},
							{ status: 201 }
						);
					}
				)
			);

			await runWrangler("preview --env staging --name test-preview");

			expect(getPreviewUrl).toContain(
				"/workers/workers/staging-worker/previews/"
			);
			expect(createDeploymentUrl).toContain(
				"/workers/workers/staging-worker/previews/preview-id-env-worker/deployments"
			);
		});

		test("should fail before making API calls when env-specific previews config is invalid", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					env: {
						staging: {
							previews: {
								browser: "not-an-object",
							},
						},
					},
				})
			);

			let requested = false;
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() => {
						requested = true;
						return HttpResponse.json({ success: true, result: {} });
					}
				)
			);

			await expect(
				runWrangler("preview --env staging --name test-preview")
			).rejects.toThrow(/previews\.browser/);
			expect(requested).toBe(false);
		});
	});

	describe("preview delete", () => {
		beforeEach(() => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "test-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
				})
			);
			msw.resetHandlers();
		});

		test("should delete a preview with --skip-confirmation", async ({
			expect,
		}) => {
			let deleteUrl: string | undefined;
			msw.use(
				http.delete(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					({ request }) => {
						deleteUrl = request.url;
						return HttpResponse.json({ success: true, result: null });
					}
				)
			);
			await runWrangler(
				"preview delete --name my-feature --skip-confirmation --worker-name test-worker"
			);
			expect(deleteUrl).toContain("/previews/my-feature");
			expect(std.out).toContain('Preview "my-feature" deleted successfully');
		});

		test("should proceed with deletion in non-interactive mode (CI fallback)", async ({
			expect,
		}) => {
			// In non-interactive/CI mode, confirm() returns the fallback value (true),
			// so deletion proceeds without prompting.
			let deleteCalled = false;
			msw.use(
				http.delete(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					() => {
						deleteCalled = true;
						return HttpResponse.json({ success: true, result: null });
					}
				)
			);
			await runWrangler(
				"preview delete --name my-feature --worker-name test-worker"
			);
			expect(deleteCalled).toBe(true);
			expect(std.out).toContain('Preview "my-feature" deleted successfully');
		});

		test("should use --worker-name to target the correct worker", async ({
			expect,
		}) => {
			let deleteUrl: string | undefined;
			msw.use(
				http.delete(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					({ request }) => {
						deleteUrl = request.url;
						return HttpResponse.json({ success: true, result: null });
					}
				)
			);
			await runWrangler(
				"preview delete --name test-branch -y --worker-name custom-worker"
			);
			expect(deleteUrl).toContain("/workers/workers/custom-worker/previews/");
		});

		test("should URL-encode the preview name when deleting", async ({
			expect,
		}) => {
			let deleteUrl: string | undefined;
			msw.use(
				http.delete(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					({ request }) => {
						deleteUrl = request.url;
						return HttpResponse.json({ success: true, result: null });
					}
				)
			);
			await runWrangler(
				'preview delete --name "Feature Branch/One" -y --worker-name test-worker'
			);
			expect(deleteUrl).toContain("/previews/Feature%20Branch%2FOne");
		});

		test("should respect env-specific worker name when deleting", async ({
			expect,
		}) => {
			writeFileSync(
				"wrangler.json",
				JSON.stringify({
					name: "top-worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					env: { staging: { name: "staging-worker" } },
				})
			);
			let deleteUrl: string | undefined;
			msw.use(
				http.delete(
					`*/accounts/:accountId/workers/workers/:workerId/previews/:previewId`,
					({ request }) => {
						deleteUrl = request.url;
						return HttpResponse.json({ success: true, result: null });
					}
				)
			);
			await runWrangler("preview delete --env staging --name test-preview -y");
			expect(deleteUrl).toContain("/workers/workers/staging-worker/previews/");
		});
	});
});
