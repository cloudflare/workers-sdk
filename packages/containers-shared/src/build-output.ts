import crypto from "node:crypto";
import path from "node:path";
import {
	cleanBuildOutputDir,
	normalizeDirectoryName,
	writeContainerConfig,
} from "@cloudflare/build-output-utils";
import { UserError } from "@cloudflare/workers-utils/errors";
import {
	cleanupBuiltImages,
	normalizeContainerImageRepositoryName,
	startContainerBuild,
} from "./build";
import { resolveInputContainerImage } from "./input-container-image";
import { runDockerCmdWithOutput, verifyDockerInstalled } from "./utils";
import type { InputContainerImage } from "./input-container-image";
import type { WriteContainerConfigOptions } from "@cloudflare/build-output-utils";
import type {
	ParsedContainerConfig,
	ParsedBuildOutputContainerConfig,
} from "@cloudflare/config";

type OutputContainerImage = Extract<
	ParsedBuildOutputContainerConfig,
	{ image: unknown }
>["image"];

const BUILD_OUTPUT_IMAGE_NAMESPACE = "cloudflare-build";
const DOCKER_REPOSITORY_NAME_LENGTH = 255;

/**
 * Builds and writes the Container portion of the Build Output Specification.
 *
 * Registry references pass through unchanged. Locally built tags are retained
 * on success so a later deploy can resolve each emitted `localReference`.
 *
 * Tags left by a previous build are removed first. Finding them means running
 * Docker, so a project with no Containers skips the lookup when the caller
 * reports that the output it replaced had no Containers either.
 *
 * @param options - The validated Container configs and Docker build environment.
 * @param options.outputRoot - Directory where `.cloudflare/output/` is written
 * and cleaned, and against which local image tags are scoped. Relative paths
 * resolve against `options.root`. Defaults to `options.root`.
 * @param options.previousOutputHadContainers - Whether the Build Output tree
 * that this build replaces held any Container output. Callers clean the tree
 * before this runs, so they must check beforehand. When omitted, previous tags
 * are always looked up.
 */
export async function buildAndWriteContainerOutput(options: {
	containers: ParsedContainerConfig[];
	root: string;
	outputRoot?: string;
	pathToDocker: string;
	previousOutputHadContainers?: boolean;
}): Promise<void> {
	if (options.outputRoot !== undefined && options.outputRoot.trim() === "") {
		throw new UserError("`outputRoot` must be a non-empty path.", {
			telemetryMessage: "invalid container build output root",
		});
	}
	const outputRoot =
		options.outputRoot !== undefined
			? path.resolve(options.root, options.outputRoot)
			: options.root;
	const localTags = new Set<string>();
	try {
		const containers = resolveContainerDirectories(options.containers);
		if (
			containers.length > 0 ||
			options.previousOutputHadContainers !== false
		) {
			await cleanupPreviousBuildOutputImageTags({
				root: outputRoot,
				pathToDocker: options.pathToDocker,
			});
		}
		const buildId = createBuildId();
		const dockerfileCount = countDockerfiles(options.containers);
		if (dockerfileCount > 0) {
			await verifyDockerInstalled({
				dockerPath: options.pathToDocker,
				operation: "building the project",
				imageNoun:
					dockerfileCount === 1
						? "the configured image"
						: "the configured images",
			});
		}

		const outputConfigs: WriteContainerConfigOptions[] = [];
		try {
			for (const { config, directoryName } of containers) {
				outputConfigs.push({
					root: outputRoot,
					directoryName,
					config: await buildContainerOutputConfig({
						config,
						root: options.root,
						outputRoot,
						pathToDocker: options.pathToDocker,
						buildId,
						localTags,
					}),
				});
			}
		} catch (error) {
			throwBuildError(error);
		}

		for (const outputConfig of outputConfigs) {
			await writeContainerConfig(outputConfig);
		}
	} catch (error) {
		await Promise.allSettled([
			cleanBuildOutputDir(outputRoot),
			cleanupBuiltImages(
				Array.from(localTags, (localTag) => ({ localTag })),
				options.pathToDocker
			),
		]);
		throw error;
	}
}

function resolveContainerDirectories(
	containers: ParsedContainerConfig[]
): Array<{ config: ParsedContainerConfig; directoryName: string }> {
	const containerNameByDirectory = new Map<string, string>();

	return containers.map((config) => {
		const directoryName = normalizeDirectoryName(config.name);
		const conflictingName = containerNameByDirectory.get(directoryName);
		if (conflictingName !== undefined) {
			throw new UserError(
				`Container names ${JSON.stringify(conflictingName)} and ${JSON.stringify(config.name)} resolve to the same Build Output directory ${JSON.stringify(directoryName)}. Rename one of the Containers.`,
				{ telemetryMessage: "container build output directory name conflict" }
			);
		}

		containerNameByDirectory.set(directoryName, config.name);
		return { config, directoryName };
	});
}

async function buildContainerOutputConfig(options: {
	config: ParsedContainerConfig;
	root: string;
	outputRoot: string;
	pathToDocker: string;
	buildId: string;
	localTags: Set<string>;
}): Promise<ParsedBuildOutputContainerConfig> {
	if (options.config.schedulingPolicy === "durable-object") {
		if (options.config.images === undefined) {
			return { ...options.config, images: undefined };
		}

		const images: NonNullable<
			Extract<
				ParsedBuildOutputContainerConfig,
				{ schedulingPolicy: "durable-object" }
			>["images"]
		> = {};
		for (const [imageName, { jurisdictions, ...image }] of Object.entries(
			options.config.images
		)) {
			const builtImage = await buildContainerImage({
				image,
				repositoryName: `${options.config.name}-${imageName}`,
				root: options.root,
				outputRoot: options.outputRoot,
				pathToDocker: options.pathToDocker,
				buildId: options.buildId,
				localTags: options.localTags,
			});
			// Deploy pushes the built image to each jurisdiction's registry.
			images[imageName] =
				jurisdictions === undefined
					? builtImage
					: { ...builtImage, jurisdictions };
		}
		return { ...options.config, images };
	}

	const image = await buildContainerImage({
		image: options.config.image,
		repositoryName: options.config.name,
		root: options.root,
		outputRoot: options.outputRoot,
		pathToDocker: options.pathToDocker,
		buildId: options.buildId,
		localTags: options.localTags,
	});
	return { ...options.config, image };
}

async function buildContainerImage(options: {
	image: InputContainerImage;
	repositoryName: string;
	root: string;
	outputRoot: string;
	pathToDocker: string;
	buildId: string;
	localTags: Set<string>;
}): Promise<OutputContainerImage> {
	const image = resolveInputContainerImage({
		image: options.image,
		root: options.root,
	});
	if ("reference" in image) {
		return image;
	}

	const localTag = createBuildOutputImageTag({
		root: options.outputRoot,
		repositoryName: options.repositoryName,
		buildId: options.buildId,
	});
	if (options.localTags.has(localTag)) {
		throw new UserError(
			`Container image name ${JSON.stringify(options.repositoryName)} conflicts with another image after Docker name normalization.`,
			{ telemetryMessage: "container build output image name conflict" }
		);
	}
	const build = await startContainerBuild({
		build: {
			tag: localTag,
			pathToDockerfile: image.dockerfile,
			buildContext: image.buildContext,
			args: image.buildVars,
			platform: "linux/amd64",
		},
		pathToDocker: options.pathToDocker,
		verifyDockerIsRunning: false,
	});
	await build.ready;

	options.localTags.add(localTag);
	return { localReference: localTag };
}

function createBuildOutputImageTag(options: {
	root: string;
	repositoryName: string;
	buildId: string;
}): string {
	const repositoryPrefix = getBuildOutputImageRepositoryPrefix(options.root);
	const maxNameLength = DOCKER_REPOSITORY_NAME_LENGTH - repositoryPrefix.length;
	const repositoryName = normalizeContainerImageRepositoryName(
		options.repositoryName
	)
		.slice(0, maxNameLength)
		.replace(/[._-]+$/g, "");

	return `${repositoryPrefix}${repositoryName}:${options.buildId}`;
}

async function cleanupPreviousBuildOutputImageTags(options: {
	root: string;
	pathToDocker: string;
}): Promise<void> {
	const repositoryPrefix = getBuildOutputImageRepositoryPrefix(options.root);
	let existingTags: string[];
	try {
		const output = runDockerCmdWithOutput(options.pathToDocker, [
			"image",
			"ls",
			"--filter",
			`reference=${repositoryPrefix}*`,
			"--format",
			"{{.Repository}}:{{.Tag}}",
		]);
		existingTags = output === "" ? [] : output.split(/\r?\n/);
	} catch {
		// Cleanup is best effort so registry-only builds do not require Docker.
		return;
	}

	if (existingTags.length > 0) {
		await cleanupBuiltImages(
			existingTags.map((localTag) => ({ localTag })),
			options.pathToDocker
		);
	}
}

function getBuildOutputImageRepositoryPrefix(root: string): string {
	return `${BUILD_OUTPUT_IMAGE_NAMESPACE}/${shortHash(path.resolve(root))}/`;
}

function shortHash(value: string): string {
	return crypto.createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function createBuildId(): string {
	return crypto.randomUUID().replaceAll("-", "").slice(0, 12);
}

function countDockerfiles(containers: ParsedContainerConfig[]): number {
	let count = 0;
	for (const config of containers) {
		if (config.schedulingPolicy === "durable-object") {
			count += Object.values(config.images ?? {}).filter(
				(image) => "dockerfile" in image
			).length;
		} else if ("dockerfile" in config.image) {
			count++;
		}
	}
	return count;
}

function throwBuildError(error: unknown): never {
	if (error instanceof UserError) {
		throw error;
	}
	if (error instanceof Error) {
		throw new UserError(error.message, {
			cause: error,
			telemetryMessage: "container build image operation failed",
		});
	}
	throw new UserError("An unknown error occurred", {
		telemetryMessage: "container build unknown error",
	});
}
