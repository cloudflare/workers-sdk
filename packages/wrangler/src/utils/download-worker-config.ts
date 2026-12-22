import {
	downloadWorkerConfig as downloadWorkerConfigBase,
	fetchWorkerConfig as fetchWorkerConfigBase,
} from "@cloudflare/deploy-helpers";
import type { ComplianceConfig } from "@cloudflare/workers-utils";
import type { RawConfig } from "@cloudflare/workers-utils/config";

export async function fetchWorkerConfig(
	complianceConfig: ComplianceConfig,
	accountId: string,
	workerName: string,
	fetchRoutes: boolean,
	fetchCustomDomains: boolean
): ReturnType<typeof fetchWorkerConfigBase> {
	return fetchWorkerConfigBase(
		complianceConfig,
		accountId,
		workerName,
		fetchRoutes,
		fetchCustomDomains
	);
}

export async function downloadWorkerConfig(
	complianceConfig: ComplianceConfig,
	workerName: string,
	entrypoint: string,
	accountId: string,
	fetchRoutes: boolean,
	fetchCustomDomains: boolean
): Promise<RawConfig> {
	return downloadWorkerConfigBase(
		complianceConfig,
		workerName,
		entrypoint,
		accountId,
		fetchRoutes,
		fetchCustomDomains
	);
}
