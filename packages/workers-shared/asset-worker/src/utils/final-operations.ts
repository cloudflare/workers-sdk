import {
	InternalServerErrorResponse,
	ServiceUnavailableResponse,
} from "../../../utils/responses";
import { ASSET_MISS_CACHE_TTL_SECONDS, AssetUnavailableError } from "./kv";
import type { PerformanceTimer } from "../../../utils/performance";
import type { Analytics } from "../analytics";
import type { Toucan } from "toucan-js";

export function handleError(
	sentry: Toucan | undefined,
	analytics: Analytics,
	err: unknown
) {
	try {
		const response =
			err instanceof AssetUnavailableError
				? new ServiceUnavailableResponse(ASSET_MISS_CACHE_TTL_SECONDS)
				: new InternalServerErrorResponse(err as Error);

		// Log to Sentry if we can
		if (sentry) {
			sentry.captureException(err);
		}

		analytics.setData({ servedBy: "error" });
		if (err instanceof Error) {
			analytics.setData({ error: err.message });
		}

		return response;
	} catch (e) {
		console.error("Error handling error", e);
		return new InternalServerErrorResponse(e as Error);
	}
}

export function submitMetrics(
	analytics: Analytics,
	performance: PerformanceTimer,
	startTimeMs: number
) {
	try {
		analytics.setData({ requestTime: performance.now() - startTimeMs });
		analytics.write();
	} catch (e) {
		console.error("Error submitting metrics", e);
	}
}
