import { existsSync } from "node:fs";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe } from "vitest";
import { deleteProject, deleteWorker } from "../../../scripts/common";
import { usesCfCli } from "../../../src/cf/config";
import {
	frameworkToTestFilter,
	frameworkTestShard,
	isExperimental,
	TEST_TIMEOUT,
	testRetries,
} from "../../helpers/constants";
import { debuglog } from "../../helpers/debuglog";
import {
	addAstroPreviewTestVar,
	addTestVarsToWranglerToml,
	getFrameworkConfig,
	runC3ForFrameworkTest,
	shouldRunTest,
	testGitCommitMessage,
	verifyCloudflareVitePluginConfigured,
	verifyDeployment,
	verifyDevScript,
	verifyPreviewScript,
	verifyTypes,
} from "../../helpers/framework-helpers";
import {
	getFrameworkTestRetries,
	selectFrameworkTests,
} from "../../helpers/framework-shard";
import { test } from "../../helpers/index";
import { recreateLogFolder } from "../../helpers/log-stream";
import { getFrameworksTests } from "./test-config";
import type { RunnerTestSuite } from "vitest";

const allFrameworkTests = getFrameworksTests();
const frameworkTests = selectFrameworkTests(
	// Balance runnable cases; quarantined and unsupported cases consume no time.
	frameworkTestShard === undefined
		? allFrameworkTests
		: allFrameworkTests.filter(shouldRunTest),
	frameworkTestShard
);

describe
	.skipIf(frameworkTests.length === 0)
	.concurrent(`E2E: Web frameworks`, () => {
		// eslint-disable-next-line no-empty-pattern -- Vitest requires the 1st argument to use object destructuring
		beforeAll(({}, ctx) => {
			if (frameworkToTestFilter) {
				debuglog("Running framework tests with filter:", frameworkToTestFilter);
				frameworkTests.forEach((testConfig) => {
					debuglog(` - ${testConfig.name}`);
				});
			}

			recreateLogFolder(ctx as RunnerTestSuite);
		});

		frameworkTests.forEach((testConfig) => {
			const frameworkConfig = {
				workersTypes: "generated" as const,
				typesPath: "./worker-configuration.d.ts",
				envInterfaceName: "Env",
				...getFrameworkConfig(testConfig.name),
			};
			// Trailing `:`-segments disambiguate tests that share a framework
			// id (and optional platform). Examples:
			//   "nuxt:pages:minimal" → label "minimal"
			//   "next:opennext"      → label "opennext"
			// getFrameworkConfig ignores non-platform labels.
			const nameParts = testConfig.name.split(":");
			const variantLabel =
				nameParts[1] === "pages" || nameParts[1] === "workers"
					? nameParts[2]
					: nameParts[1];
			test.runIf(shouldRunTest(testConfig))(
				`${frameworkConfig.id} (${frameworkConfig.platform ?? "pages"})${
					variantLabel ? ` [${variantLabel}]` : ""
				}`,
				{
					retry: getFrameworkTestRetries(testConfig.retry, testRetries),
					timeout: testConfig.timeout || TEST_TIMEOUT,
				},
				async ({ expect, logStream, project }) => {
					if (!testConfig.verifyDeploy) {
						expect(
							true,
							"A `deploy` configuration must be defined for all framework tests"
						).toBe(false);
						return;
					}

					try {
						const deploymentUrl = await runC3ForFrameworkTest(
							expect,
							frameworkConfig.id,
							project.path,
							logStream,
							{
								argv: [
									...(isExperimental ? ["--experimental"] : []),
									...(testConfig.testCommitMessage ? ["--git"] : ["--no-git"]),
									...(testConfig.argv ?? []),
									...(testConfig.flags ? ["--", ...testConfig.flags] : []),
								],
								promptHandlers: testConfig.promptHandlers,
								extraEnv: testConfig.extraEnv,
							}
						);

						// Relevant project files should have been created
						expect(project.path).toExist();
						const pkgJsonPath = join(project.path, "package.json");
						expect(pkgJsonPath).toExist();

						// The project's Cloudflare CLI should be installed
						const cliPackage = usesCfCli(project.path) ? "cf" : "wrangler";
						expect(join(project.path, "node_modules", cliPackage)).toExist();

						if (cliPackage === "cf" && frameworkConfig.id === "astro") {
							addAstroPreviewTestVar(project.path);
						} else {
							await addTestVarsToWranglerToml(project.path);
						}

						if (testConfig.testCommitMessage) {
							await testGitCommitMessage(
								expect,
								project.name,
								frameworkConfig.id,
								project.path,
								testConfig.expectFrameworkCli
							);
						}

						// Make a request to the deployed project and verify it was successful
						await verifyDeployment(
							expect,
							testConfig,
							frameworkConfig.id,
							project.name,
							`${deploymentUrl}${testConfig.verifyDeploy.route}`,
							testConfig.verifyDeploy.expectedText
						);

						// Copy over any platform specific test fixture files
						const platformFixturePath = join(
							__dirname,
							"fixtures",
							frameworkConfig.id,
							frameworkConfig.platform
						);
						if (existsSync(platformFixturePath)) {
							await cp(platformFixturePath, project.path, {
								recursive: true,
								force: true,
							});
						} else {
							// Copy over any platform agnostic test fixture files
							const fixturePath = join(
								__dirname,
								"fixtures",
								frameworkConfig.id
							);
							if (existsSync(fixturePath)) {
								await cp(fixturePath, project.path, {
									recursive: true,
									force: true,
								});
							}
						}

						await verifyDevScript(
							expect,
							testConfig,
							frameworkConfig,
							project.path,
							logStream
						);

						await verifyPreviewScript(
							expect,
							testConfig,
							frameworkConfig,
							project.path,
							logStream
						);

						await verifyTypes(
							expect,
							testConfig,
							frameworkConfig,
							project.path
						);

						await verifyCloudflareVitePluginConfigured(
							expect,
							testConfig,
							project.path
						);
					} catch (e) {
						expect.fail(
							"Failed due to an exception while running C3. See logs for more details. Error: " +
								e
						);
					} finally {
						// Cleanup the project in case we need to retry it
						if (frameworkConfig.platform === "workers") {
							await deleteWorker(project.name);
						} else {
							await deleteProject(project.name);
						}
					}
				}
			);
		});
	});
