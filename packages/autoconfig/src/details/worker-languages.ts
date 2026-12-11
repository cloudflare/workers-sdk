import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseTOML, readFileSync } from "@cloudflare/workers-utils";
import { isRecord } from "../wrangler-config/helpers";
import type { AutoConfigLogger } from "../context";

/** Why automatic setup refuses a project, and what to record for telemetry. */
interface UnsupportedWorkerLanguage {
	message: string;
	telemetryMessage: string;
}

/**
 * Detects a Rust or Python Worker. Automatic setup can't configure these yet, because their own
 * tools build them: `worker-build` for Rust and pywrangler for Python.
 *
 * @param projectPath The project folder
 * @param logger Receives why a manifest that can't be parsed was skipped
 * @returns The refusal, or `undefined` if the project isn't a Rust or Python Worker
 */
export function findUnsupportedWorkerLanguage(
	projectPath: string,
	logger: AutoConfigLogger
): UnsupportedWorkerLanguage | undefined {
	const cargo = readTOMLFile(projectPath, "Cargo.toml", logger);
	const crateTypes = isRecord(cargo?.lib) ? cargo.lib["crate-type"] : undefined;
	const cargoTargets = cargo?.target;
	const cargoDependencyTables = [
		cargo?.dependencies,
		// Workers often declare `worker` only for wasm32, in `[target.'cfg(…)'.dependencies]`
		...(isRecord(cargoTargets)
			? Object.values(cargoTargets).map((target) =>
					isRecord(target) ? target.dependencies : undefined
				)
			: []),
	];
	// A workers-rs Worker is a `cdylib` crate that depends on the `worker` crate, which it may rename
	if (
		Array.isArray(crateTypes) &&
		crateTypes.includes("cdylib") &&
		cargoDependencyTables.some(
			(dependencies) =>
				isRecord(dependencies) &&
				Object.entries(dependencies).some(
					([name, dependency]) =>
						(isRecord(dependency) && typeof dependency.package === "string"
							? dependency.package
							: name) === "worker"
				)
		)
	) {
		return {
			message:
				"This looks like a Rust Worker, which automatic setup doesn't support yet. Use Wrangler to develop and deploy it: https://developers.cloudflare.com/workers/languages/rust/",
			telemetryMessage: "autoconfig rust worker unsupported",
		};
	}

	const pyproject = readTOMLFile(projectPath, "pyproject.toml", logger);
	const project = pyproject?.project;
	const dependencyGroups = pyproject?.["dependency-groups"];
	const requirements = [
		isRecord(project) ? project.dependencies : undefined,
		...(isRecord(dependencyGroups) ? Object.values(dependencyGroups) : []),
	].flat();
	// `workers-py` provides pywrangler, which vendors the packages a Python Worker needs
	if (
		requirements.some(
			(requirement) =>
				typeof requirement === "string" &&
				/^workers[-_.]+py(?![\w.-])/i.test(requirement.trim())
		)
	) {
		return {
			message:
				"This looks like a Python Worker, which automatic setup doesn't support yet. Use pywrangler to develop and deploy it: https://developers.cloudflare.com/workers/languages/python/",
			telemetryMessage: "autoconfig python worker unsupported",
		};
	}

	return undefined;
}

function readTOMLFile(
	projectPath: string,
	fileName: string,
	logger: AutoConfigLogger
): Record<string, unknown> | undefined {
	const filePath = join(projectPath, fileName);
	if (!existsSync(filePath)) {
		return undefined;
	}
	try {
		const contents = parseTOML(readFileSync(filePath), filePath);
		return isRecord(contents) ? contents : undefined;
	} catch (error) {
		// A manifest that can't be parsed says nothing about the Worker, and it mustn't stop the
		// project from being detected as something else, such as a static site
		logger.debug(`Skipping ${fileName}, which can't be parsed:`, error);
		return undefined;
	}
}
