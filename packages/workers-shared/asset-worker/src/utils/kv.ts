import type { Toucan } from "toucan-js";

export type AssetMetadata = {
	contentType: string;
};

/**
 * How long a KV "not found" for an asset can stay cached in a colo. KV caches
 * negative lookups for the read's `cacheTtl`, and a miss is re-read with this
 * value, so retrying sooner can return the same cached miss.
 */
export const ASSET_MISS_CACHE_TTL_SECONDS = 60;

/**
 * Thrown when an asset listed in the manifest can't be read from KV, either
 * because every read failed or because KV returned no value. The manifest is
 * the source of truth for which assets exist, so both mean storage is
 * temporarily unable to serve the asset, not that the asset is missing.
 */
export class AssetUnavailableError extends Error {
	override name = "AssetUnavailableError";
}

export async function getAssetWithMetadataFromKV(
	assetsKVNamespace: KVNamespace,
	assetKey: string,
	sentry?: Toucan,
	retries = 3
) {
	let attempts = 0;

	while (attempts <= retries) {
		try {
			const asset = await assetsKVNamespace.getWithMetadata<AssetMetadata>(
				assetKey,
				{
					type: "stream",
					cacheTtl: 31536000, // 1 year
				}
			);

			if (asset.value === null) {
				// Don't cache a 404 for a year by re-requesting with a short cacheTtl
				const retriedAsset =
					await assetsKVNamespace.getWithMetadata<AssetMetadata>(assetKey, {
						type: "stream",
						cacheTtl: ASSET_MISS_CACHE_TTL_SECONDS,
					});

				if (retriedAsset.value !== null && sentry) {
					sentry.captureException(
						new Error(
							`Initial request for asset ${assetKey} failed, but subsequent request succeeded.`
						)
					);
				}

				return retriedAsset;
			}
			return asset;
		} catch (err) {
			if (attempts >= retries) {
				let message = `KV GET ${assetKey} failed.`;
				if (err instanceof Error) {
					message = `KV GET ${assetKey} failed: ${err.message}`;
				}
				throw new AssetUnavailableError(message);
			}

			// Exponential backoff, 1 second first time, then 2 second, then 4 second etc.
			await new Promise((resolvePromise) =>
				setTimeout(resolvePromise, Math.pow(2, attempts++) * 1000)
			);
		}
	}
}
