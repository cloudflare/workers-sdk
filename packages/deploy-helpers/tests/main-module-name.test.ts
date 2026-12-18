import { readFileSync } from "node:fs";
import { defaultWranglerConfig } from "@cloudflare/workers-utils/config";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, it, vi } from "vitest";
import deploy from "../src/deploy/deploy";
import versionsUpload from "../src/deploy/versions-upload";
import { initDeployHelpersContext } from "../src/shared/context";
import type {
	ContainerlessConfig,
	SharedDeployVersionsProps,
	WorkerBuildResult,
} from "../src/shared/types";

const { containers: _containers, ...config } = {
	...defaultWranglerConfig,
	dependencies_instrumentation: { enabled: false },
	name: "worker",
};

const sharedProps = {
	accountId: undefined,
	assetsDir: undefined,
	cliVars: {},
	compatibilityDate: "2026-12-01",
	compatibilityFlags: [],
	containers: {
		durableObjects: { builtImages: [] },
		source: undefined,
		standard: { builtImages: [], normalized: [] },
	},
	dryRun: true,
	entry: {
		configPath: undefined,
		file: "bundle/assets/index.js",
		format: "modules",
		moduleRoot: "bundle/assets",
		projectRoot: ".",
		exports: [],
	},
	env: undefined,
	experimentalAutoCreate: false,
	isWorkersSite: false,
	keepVars: false,
	main: "assets/index.js",
	message: undefined,
	name: "worker",
	outfile: "upload.bin",
	resourcesProvision: false,
	secretsFile: undefined,
	sendMetrics: false,
	skipProvisioningConfigWriteback: false,
	strict: false,
	tag: undefined,
} satisfies SharedDeployVersionsProps;

const buildResult = {
	bundleType: "esm",
	content: 'export { default } from "./lazy.js";',
	dependencies: {},
	mainModuleName: "assets/index.js",
	modules: [
		{
			name: "assets/lazy.js",
			filePath: "bundle/assets/lazy.js",
			content: "export default {};",
			type: "esm",
		},
	],
	resolvedEntryPointPath: "bundle/assets/index.js",
	sourceMaps: undefined,
} satisfies WorkerBuildResult;

/** Reads the upload form that a dry run wrote to `outfile`. */
async function readUploadedModules() {
	const body = readFileSync(sharedProps.outfile);
	const boundary = body.toString("latin1", 2, body.indexOf("\r\n"));
	const response = new Response(body, {
		headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
	});
	// eslint-disable-next-line @typescript-eslint/no-deprecated -- formData() is the standard Web API; only deprecated on undici's server-side types
	const form = await response.formData();
	const metadata = JSON.parse(String(form.get("metadata")));
	return {
		mainModule: metadata.main_module,
		parts: [...form.keys()].filter((key) => key !== "metadata"),
	};
}

describe("main module name", () => {
	runInTempDir();

	beforeEach(() => {
		initDeployHelpersContext({
			confirm: vi.fn(),
			fetchKVGetValue: vi.fn(),
			fetchListResult: vi.fn(),
			fetchPagedListResult: vi.fn(),
			fetchResult: vi.fn(),
			logger: {
				debug: vi.fn(),
				error: vi.fn(),
				info: vi.fn(),
				log: vi.fn(),
				warn: vi.fn(),
			} as never,
			prompt: vi.fn(),
			select: vi.fn(),
		});
	});

	it("deploy uploads the entry under mainModuleName", async ({ expect }) => {
		await deploy(
			{
				...sharedProps,
				command: "deploy",
				containersRollout: undefined,
				dispatchNamespace: undefined,
				legacyAssetPaths: undefined,
				logpush: undefined,
				oldAssetTtl: undefined,
				routes: [],
				triggers: undefined,
			},
			config as ContainerlessConfig,
			buildResult,
			{
				deployCommand: "test-cli deploy",
				versionsDeployCommand: "test-cli versions deploy",
				d1ListCommand: "test-cli d1 list",
				d1DeleteCommand: "test-cli d1 delete <database-id>",
				queueCreateCommand: (queueName) => `test-cli queue create ${queueName}`,
				secretPutCommand: "test-cli secret put",
				workersDevConfigFieldName: "workersDev",
				workersDevConfigAssignment: (value) => `workersDev: ${value}`,
				previewUrlsConfigFieldName: "previewUrls",
				previewUrlsConfigAssignment: (value) => `previewUrls: ${value}`,
				configFileName: "test config",
				observabilityTargetPercentageField: "targetInstancePercentage",
				observabilityTargetCountField: "targetInstanceCount",
				syncWorkersSite: undefined,
			}
		);

		expect(await readUploadedModules()).toEqual({
			mainModule: "assets/index.js",
			parts: ["assets/index.js", "assets/lazy.js"],
		});
	});

	it("versions upload uploads the entry under mainModuleName", async ({
		expect,
	}) => {
		await versionsUpload(
			{ ...sharedProps, command: "versions upload", previewAlias: undefined },
			config as ContainerlessConfig,
			buildResult,
			{
				deployCommand: "test-cli deploy",
				versionsUploadCommand: "test-cli versions upload",
				versionsDeployCommand: "test-cli versions deploy",
				triggersDeployCommand: "test-cli triggers deploy",
				d1ListCommand: "test-cli d1 list",
				d1DeleteCommand: "test-cli d1 delete <database-id>",
				queueCreateCommand: (queueName) => `test-cli queue create ${queueName}`,
				versionsSecretPutCommand: "test-cli versions secret put",
			}
		);

		expect(await readUploadedModules()).toEqual({
			mainModule: "assets/index.js",
			parts: ["assets/index.js", "assets/lazy.js"],
		});
	});
});
