import { DEFAULT_COMPAT_DATE } from "./default-compat-date";
import { mapWorkerMetadataBindings } from "./map-worker-metadata-bindings";
import type { RawConfig } from "./config";
import type {
	CustomDomainRoute,
	Route,
	TailConsumer,
	ZoneNameRoute,
} from "./config/environment";
import type { WorkerMetadataBinding } from "./types";
import type { AssetConfig } from "@cloudflare/workers-shared/utils/types";
import type { Worker } from "cloudflare/resources/workers/beta/workers";
import type { Version } from "cloudflare/resources/workers/beta/workers/versions";
import type { Domain } from "cloudflare/resources/workers/domains";
import type { ScheduleGetResponse } from "cloudflare/resources/workers/scripts/schedules";

type RoutesRes = {
	id: string;
	pattern: string;
	zone_name: string;
	script: string;
}[];

interface APIWorkerConfig {
	/* sourced from https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/list/ */
	name: string; // property renamed from `id`...
	entrypoint: string;
	tags: string[] | null;
	compatibility_date: string;
	compatibility_flags: string[];
	logpush: boolean | undefined;
	routes: RoutesRes;
	tail_consumers: TailConsumer[] | undefined | null;
	migration_tag?: string;

	/* sourced from https://developers.cloudflare.com/api/resources/workers/subresources/domains/methods/list/ */
	domains: Domain[];
	/* sourced from https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/schedules/methods/get/ */
	schedules: ScheduleGetResponse.Schedule[];

	/* sourced from https://developers.cloudflare.com/api/resources/workers/subresources/beta/subresources/workers/subresources/versions/methods/get/ using `{version_id}` of `latest` */
	assets?: AssetConfig;
	bindings: WorkerMetadataBinding[];
	observability: Worker.Observability | undefined;
	limits: { cpu_ms?: number; subrequests?: number } | undefined;
	placement: Version.Placement | undefined;
	subdomain: {
		enabled: boolean;
		previews_enabled: boolean;
		/** The stored email part of `workers_dev`. Null when unset, and missing when the API does not have the feature. */
		email_enabled?: boolean | null;
	};
}

/**
 * Builds `workers_dev` from the Worker's subdomain settings. The object form is only used
 * when an explicit email value is stored, so Workers without one keep the boolean form.
 * The email address needs the workers.dev URL, so a config can't express the address on with
 * the URL off. That stored state becomes `false`, and the next deploy turns the address off.
 */
function constructWorkersDev(
	subdomain: APIWorkerConfig["subdomain"]
): RawConfig["workers_dev"] {
	const { enabled, email_enabled } = subdomain;
	if (typeof email_enabled !== "boolean" || (!enabled && email_enabled)) {
		return enabled;
	}
	return { http: enabled, email: email_enabled };
}

/**
 * Given information about a Worker,
 * construct a Wrangler config file for the application.
 *
 * @param config - The Worker configuration sourced from the Cloudflare API
 * @returns A Wrangler-compatible raw config object
 */
export function constructWranglerConfig(config: APIWorkerConfig): RawConfig {
	const mappedBindings = mapWorkerMetadataBindings(config.bindings);

	const durableObjectClassNames = config.bindings
		.filter(
			(binding) =>
				binding.type === "durable_object_namespace" &&
				binding.script_name === config.name
		)
		.map(
			(durableObject) => (durableObject as { class_name: string }).class_name
		);

	const allRoutes: Route[] = [
		...config.routes.map<ZoneNameRoute>((r) => ({
			pattern: r.pattern,
			zone_name: r.zone_name,
		})),
		...config.domains.map<CustomDomainRoute>((c) => ({
			pattern: c.hostname as string,
			zone_name: c.zone_name,
			custom_domain: true,
			enabled: (c as typeof c & { enabled: boolean }).enabled,
			previews_enabled: (c as typeof c & { previews_enabled: boolean })
				.previews_enabled,
		})),
	];

	return {
		name: config.name,
		main: config.entrypoint,
		workers_dev: constructWorkersDev(config.subdomain),
		preview_urls: config.subdomain.previews_enabled,
		compatibility_date: config.compatibility_date ?? DEFAULT_COMPAT_DATE,
		compatibility_flags: config.compatibility_flags,
		...(allRoutes.length ? { routes: allRoutes } : {}),
		placement:
			config.placement?.mode === "smart" ? { mode: "smart" } : undefined,
		limits: config.limits,
		...(durableObjectClassNames.length && config.migration_tag
			? {
					migrations: [
						{
							tag: config.migration_tag,
							new_classes: durableObjectClassNames,
						},
					],
				}
			: {}),
		...(config.schedules.length
			? {
					triggers: {
						crons: config.schedules.map((scheduled) => scheduled.cron),
					},
				}
			: {}),
		tail_consumers: config.tail_consumers ?? undefined,
		observability: config.observability,
		...mappedBindings,
	};
}
