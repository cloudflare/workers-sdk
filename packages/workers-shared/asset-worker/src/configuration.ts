import { normalizeBasePath } from "../../utils/base-path";
import { resolveCompatibilityOptions } from "./compatibility-flags";
import type {
	AssetConfig,
	MetadataHeaders,
	PagesMetadata,
} from "../../utils/types";
import type { NormalizedAssetConfig } from "./types";

/** Converts the rules of any Pages deployment to their current format. */
function getPagesRules({
	redirects,
	headers,
}: PagesMetadata): Pick<AssetConfig, "redirects" | "headers"> {
	const headerRules =
		headers?.version === 1
			? Object.fromEntries(
					Object.entries(headers.rules).map(([path, set]) => [path, { set }])
				)
			: headers?.rules;
	return {
		redirects: redirects && { staticRules: {}, ...redirects, version: 1 },
		headers: headers && { version: 2, rules: headerRules as MetadataHeaders },
	};
}

export const normalizeConfiguration = (
	configuration?: AssetConfig
): NormalizedAssetConfig => {
	const compatibilityOptions = resolveCompatibilityOptions(configuration);
	const basePath = normalizeBasePath(configuration?.base_path ?? "/");
	if (!basePath.valid) {
		throw new Error(`Invalid assets base_path: ${basePath.error}`);
	}

	const rules = configuration?.pages
		? getPagesRules(configuration.pages)
		: configuration;

	return {
		compatibility_date: compatibilityOptions.compatibilityDate,
		compatibility_flags: compatibilityOptions.compatibilityFlags,
		html_handling: configuration?.html_handling ?? "auto-trailing-slash",
		not_found_handling: configuration?.not_found_handling ?? "none",
		base_path: basePath.value,
		redirects: rules?.redirects ?? {
			version: 1,
			staticRules: {},
			rules: {},
		},
		headers: rules?.headers ?? {
			version: 2,
			rules: {},
		},
		pages: configuration?.pages,
		has_static_routing: configuration?.has_static_routing ?? false,
		account_id: configuration?.account_id ?? -1,
		script_id: configuration?.script_id ?? -1,
		debug: configuration?.debug ?? false,
	};
};
