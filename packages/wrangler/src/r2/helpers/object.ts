import { FatalError, UserError } from "@cloudflare/workers-utils";
import {
	bucketFormatMessage,
	isValidR2BucketName,
} from "@cloudflare/workers-utils/config";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import prettyBytes from "pretty-bytes";
import { fetchR2Objects } from "../../cfetch/internal";
import { getLocalPersistencePath } from "../../dev/get-local-persistence-path";
import { getDefaultPersistRoot } from "../../dev/miniflare";
import { MAX_UPLOAD_SIZE_BYTES } from "../constants";
import type { R2Bucket } from "@cloudflare/workers-types/experimental";
import type { ComplianceConfig } from "@cloudflare/workers-utils";
import type { Config } from "@cloudflare/workers-utils/config";
import type { ReplaceWorkersTypes } from "miniflare";
import type { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import type { HeadersInit } from "undici";

/**
 * Downloads an object
 */
export async function getR2Object(
	complianceConfig: ComplianceConfig,
	accountId: string,
	bucketName: string,
	objectName: string,
	jurisdiction?: string
): Promise<ReadableStream | null> {
	const headers: HeadersInit = {};
	if (jurisdiction !== undefined) {
		headers["cf-r2-jurisdiction"] = jurisdiction;
	}
	const response = await fetchR2Objects(
		complianceConfig,
		`/accounts/${accountId}/r2/buckets/${bucketName}/objects/${objectName}`,
		{
			method: "GET",
			headers,
		}
	);

	return response === null ? null : response.body;
}

/**
 * Validate upload size.
 *
 * Throws a FatalError if the size exceeds the maximum allowed upload size.
 *
 * @param sizeBytes the size of the object to upload in bytes
 */
export function validateUploadSize(key: string, sizeBytes: number): void {
	if (sizeBytes > MAX_UPLOAD_SIZE_BYTES) {
		throw new FatalError(
			`Error: Wrangler only supports uploading files up to ${prettyBytes(
				MAX_UPLOAD_SIZE_BYTES,
				{ binary: true }
			)} in size\n${key} is ${prettyBytes(sizeBytes, {
				binary: true,
			})} in size`,
			{ code: 1, telemetryMessage: "r2 object upload too large" }
		);
	}
}

const putHeaderKeys = [
	"cache-control",
	"content-disposition",
	"content-encoding",
	"content-language",
	"content-length",
	"content-type",
	"expires",
] as const;

/**
 * Uploads an object to remote R2
 */
export async function putRemoteObject(
	complianceConfig: ComplianceConfig,
	accountId: string,
	bucketName: string,
	objectName: string,
	object: Readable | ReadableStream | Buffer,
	options: Record<(typeof putHeaderKeys)[number], string | undefined>,
	force: boolean,
	jurisdiction?: string,
	storageClass?: string
): Promise<void> {
	const headers: HeadersInit = {};
	for (const key of putHeaderKeys) {
		const value = options[key] || "";
		if (value && typeof value === "string") {
			headers[key] = value;
		}
	}
	if (jurisdiction !== undefined) {
		headers["cf-r2-jurisdiction"] = jurisdiction;
	}

	if (storageClass !== undefined) {
		headers["cf-r2-storage-class"] = storageClass;
	}
	if (!force) {
		headers["cf-r2-data-catalog-check"] = "true";
	}

	const result = await fetchR2Objects(
		complianceConfig,
		`/accounts/${accountId}/r2/buckets/${bucketName}/objects/${objectName}`,
		{
			body: object,
			headers,
			method: "PUT",
			duplex: "half",
		}
	);
	if (result === null) {
		throw new UserError("The specified bucket does not exist.", {
			telemetryMessage: "r2 object put bucket not found",
		});
	}
}
/**
 * Delete an Object
 */
export async function deleteR2Object(
	complianceConfig: ComplianceConfig,
	accountId: string,
	bucketName: string,
	objectName: string,
	force: boolean,
	jurisdiction?: string
): Promise<void> {
	const headers: HeadersInit = {};
	if (jurisdiction !== undefined) {
		headers["cf-r2-jurisdiction"] = jurisdiction;
	}
	if (!force) {
		headers["cf-r2-data-catalog-check"] = "true";
	}
	await fetchR2Objects(
		complianceConfig,
		`/accounts/${accountId}/r2/buckets/${bucketName}/objects/${objectName}`,
		{ method: "DELETE", headers }
	);
}

export async function usingLocalBucket<T>(
	persistTo: string | undefined,
	config: Config,
	bucketName: string,
	closure: (
		namespace: ReplaceWorkersTypes<R2Bucket>,
		mf: Miniflare
	) => Promise<T>
): Promise<T> {
	const persist = getLocalPersistencePath(persistTo, config);
	const resourcePersistencePath = getDefaultPersistRoot(persist);
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			// TODO(soon): import `reduceError()` from `miniflare:shared`
			script: `
    function reduceError(e) {
      return {
        name: e?.name,
        message: e?.message ?? String(e),
        stack: e?.stack,
        cause: e?.cause === undefined ? undefined : reduceError(e.cause),
      };
    }
    export default {
      async fetch(request, env, ctx) {
        try {
          if (request.method !== "PUT") return new Response(null, { status: 405 });
          const url = new URL(request.url);
          const key = decodeURIComponent(url.pathname.substring(1));
          const optsHeader = request.headers.get("Wrangler-R2-Put-Options");
          const opts = JSON.parse(optsHeader);
          await env.BUCKET.put(key, request.body, opts);
          return new Response(null, { status: 204 });
        } catch (e) {
          const error = reduceError(e);
          return Response.json(error, {
            status: 500,
            headers: { "MF-Experimental-Error-Stack": "true" },
          });
        }
      }
    }`,
			resourcePersistencePath,
			r2Buckets: { BUCKET: bucketName },
		})
	);
	const bucket = await mf.getR2Bucket("BUCKET");
	try {
		return await closure(bucket, mf);
	} finally {
		await mf.dispose();
	}
}

/**
 * Extract the bucket and key from an object path, validating the bucket name in the process.
 *
 * Throws when an invalid format is provided or when the bucket name is invalid.
 *
 * @param objectPath The path passed to wrangler commands in the format `{bucket}/{key}`
 * @returns The bucket and key extracted from the object path
 */
export function validateAndReturnBucketAndKey(objectPath: string): {
	bucket: string;
	key: string;
} {
	// Path format is `<bucket>/<key>`
	const match = /^(?<bucket>[^/]+)\/(?<key>.*)/.exec(objectPath);
	if (match === null || !match.groups) {
		throw new UserError(
			`The object path must be in the form of {bucket}/{key} you provided ${objectPath}`,
			{ telemetryMessage: "r2 object path invalid format" }
		);
	}
	const { bucket, key } = match.groups;
	if (!isValidR2BucketName(bucket)) {
		throw new UserError(
			`The bucket name "${bucket}" is invalid. ${bucketFormatMessage}`,
			{ telemetryMessage: "r2 object path invalid bucket name" }
		);
	}

	return { bucket, key };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

/** An HTTP-date in the IMF-fixdate format, e.g. "Wed, 21 Oct 2026 07:28:00 GMT". */
const IMF_FIXDATE =
	/^(?<weekday>[A-Z][a-z]{2}), (?<day>\d{2}) (?<month>[A-Z][a-z]{2}) (?<year>\d{4}) (?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2}) GMT$/;

/**
 * An ISO 8601 date, e.g. "2026-10-21", or a date-time with an explicit time
 * zone, e.g. "2026-10-21T07:28:00Z" or "2026-10-21T07:28:00,123+0200". A
 * date-time without a time zone is left out, as it would be read in the
 * machine's local time zone.
 */
const ISO_8601 =
	/^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})(T(?<hour>\d{2}):(?<minute>\d{2})(:(?<second>\d{2})([.,](?<fraction>\d+))?)?(Z|(?<offsetSign>[+-])(?<offsetHour>\d{2}):?(?<offsetMinute>\d{2})))?$/;

/**
 * Builds the time named by the fields of a date matched by `IMF_FIXDATE` or
 * `ISO_8601`. It is built from the fields, rather than with `Date.parse()`,
 * which rolls over values such as 31 February and reads some years below 100
 * as 19xx or 20xx.
 *
 * @param fields the named groups of the match
 * @returns the time as milliseconds since the Unix epoch, or `NaN` if a field is
 * out of range or the weekday doesn't match the date
 */
function toEpochMilliseconds(
	fields: Record<string, string | undefined>
): number {
	const year = Number(fields.year);
	const month = /^\d+$/.test(fields.month ?? "")
		? Number(fields.month) - 1
		: MONTHS.indexOf(fields.month ?? "");
	const day = Number(fields.day);
	const hour = Number(fields.hour ?? 0);
	const minute = Number(fields.minute ?? 0);
	const second = Number(fields.second ?? 0);
	const millisecond = Number(
		(fields.fraction ?? "").padEnd(3, "0").slice(0, 3)
	);
	const offsetHour = Number(fields.offsetHour ?? 0);
	const offsetMinute = Number(fields.offsetMinute ?? 0);
	if (
		month < 0 ||
		month > 11 ||
		hour > 23 ||
		minute > 59 ||
		second > 59 ||
		offsetHour > 23 ||
		offsetMinute > 59
	) {
		return Number.NaN;
	}
	const date = new Date(0);
	date.setUTCFullYear(year, month, day);
	date.setUTCHours(hour, minute, second, millisecond);
	if (
		date.getUTCFullYear() !== year ||
		date.getUTCMonth() !== month ||
		date.getUTCDate() !== day ||
		(fields.weekday !== undefined &&
			WEEKDAYS[date.getUTCDay()] !== fields.weekday)
	) {
		return Number.NaN;
	}
	const offsetSign = fields.offsetSign === "-" ? -1 : 1;
	return (
		date.getTime() - offsetSign * (offsetHour * 60 + offsetMinute) * 60_000
	);
}

/**
 * Converts an `--expires` value into the epoch milliseconds a local R2 bucket
 * stores as `cacheExpiry`.
 *
 * Remote uploads send `--expires` verbatim as the `Expires` header, so local
 * uploads accept the dates that header is usually given: an HTTP-date in the
 * IMF-fixdate format, or an ISO 8601 date. A plain number is kept as epoch
 * milliseconds, as before.
 *
 * @param expires the value passed to `--expires`
 * @param telemetryMessage the telemetry label for the command being run
 * @returns the expiry as milliseconds since the Unix epoch
 * @throws {UserError} if the value is not a real date in one of those formats
 */
export function parseLocalExpires(
	expires: string,
	telemetryMessage: string
): number {
	const value = expires.trim();
	let time = Number.NaN;
	if (/^[+-]?\d+(\.\d+)?$/.test(value)) {
		// Only the whole part is read, as the `parseInt()` this replaced did, so a
		// long fraction can't round the value up.
		const milliseconds = Number(value.split(".")[0]);
		if (
			Number.isSafeInteger(milliseconds) &&
			!Number.isNaN(new Date(milliseconds).getTime())
		) {
			time = milliseconds;
		}
	} else {
		const match = IMF_FIXDATE.exec(value) ?? ISO_8601.exec(value);
		if (match?.groups) {
			time = toEpochMilliseconds(match.groups);
		}
	}
	if (Number.isNaN(time)) {
		throw new UserError(
			`The --expires value "${expires}" is not a valid date. Use an HTTP-date in the form "Wed, 21 Oct 2026 07:28:00 GMT", an ISO 8601 date such as "2026-10-21", or milliseconds since the Unix epoch.`,
			{ telemetryMessage }
		);
	}
	return time;
}
