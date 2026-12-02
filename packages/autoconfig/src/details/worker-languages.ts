import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseTOML, readFileSync } from "@cloudflare/workers-utils";
import { isRecord } from "../wrangler-config/helpers";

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
 * @returns The refusal, or `undefined` if the project isn't a Rust or Python Worker
 */
export function findUnsupportedWorkerLanguage(
	projectPath: string
): UnsupportedWorkerLanguage | undefined {
	const cargoDependencies = readTOMLFile(
		projectPath,
		"Cargo.toml"
	)?.dependencies;
	// `worker` is the workers-rs crate
	if (isRecord(cargoDependencies) && "worker" in cargoDependencies) {
		return {
			message:
				"This looks like a Rust Worker, which automatic setup doesn't support yet. Use Wrangler to develop and deploy it: https://developers.cloudflare.com/workers/languages/rust/",
			telemetryMessage: "autoconfig rust worker unsupported",
		};
	}

	const pyproject = readTOMLFile(projectPath, "pyproject.toml");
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
	fileName: string
): Record<string, unknown> | undefined {
	const filePath = join(projectPath, fileName);
	if (!existsSync(filePath)) {
		return undefined;
	}
	const contents = parseTOML(readFileSync(filePath), filePath);
	return isRecord(contents) ? contents : undefined;
}
