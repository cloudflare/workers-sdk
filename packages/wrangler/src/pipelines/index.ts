import { setTimeout } from "node:timers/promises";
import {
	HeadBucketCommand,
	ListObjectsV2Command,
	S3Client,
} from "@aws-sdk/client-s3";
import {
	APIError,
	FatalError,
	getCloudflareApiEnvironmentFromEnv,
} from "@cloudflare/workers-utils";
import { createAlias, createNamespace } from "../core/create-command";
import { logger } from "../logger";
import { getR2Bucket } from "../r2/helpers/bucket";
import { generateR2ServiceToken } from "./client";
import type { ComplianceConfig } from "@cloudflare/workers-utils";

export const BYTES_PER_MB = 1000 * 1000;

// flags to skip delays/validation for tests
let __testSkipDelaysFlag = false;
let __testSkipCredentialValidationFlag = false;

/**
 * Verify the credentials used by the S3Client can access a R2 bucket by performing the
 * HeadBucket operation. It will retry up to 10 times over 10s to handle newly
 * created credentials that might not be active yet (can take a few seconds to propagate).
 *
 * @param r2
 * @param bucketName
 */
async function verifyBucketAccess(r2: S3Client, bucketName: string) {
	const MAX_ATTEMPTS = 10;
	const DELAY_MS = 1000;

	const checkCredentials = async () => {
		logger.debug(`Checking if credentials are active`);
		await r2.send(new HeadBucketCommand({ Bucket: bucketName }));
	};

	for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
		try {
			logger.debug(`Attempt ${attempt} of ${MAX_ATTEMPTS}`);
			await checkCredentials();
			return;
		} catch (error) {
			logger.debug("HeadBucket request failed", error);
			if (attempt === MAX_ATTEMPTS) {
				throw error;
			}
			await setTimeout(DELAY_MS);
		}
	}
}

/**
 * Jurisdictions for pipelines streams and R2 buckets; omitting `--jurisdiction`
 * means the default jurisdiction. `eu` and `us` are left out while they roll
 * out: an `eu` or `us` bucket makes a default sink, so a stream couldn't share
 * its sink's jurisdiction as a pipeline requires.
 */
export const JURISDICTION_CHOICES = ["fedramp"];

export interface AuthorizeR2BucketOptions {
	/** Suppress log messages (for callers that handle their own output) */
	quiet?: boolean;
	/** The bucket's jurisdiction; omit for a default bucket. */
	jurisdiction?: string;
}

/**
 * Check that R2 access keys can list objects in a bucket.
 *
 * @param accountId - The account that owns the bucket.
 * @param bucketName - The bucket to check.
 * @param accessKeyId - The R2 access key ID.
 * @param secretAccessKey - The R2 secret access key.
 * @param jurisdiction - The bucket's jurisdiction; omit for a default bucket.
 * @throws If the credentials can't access the bucket.
 */
export async function verifyR2Credentials(
	accountId: string,
	bucketName: string,
	accessKeyId: string,
	secretAccessKey: string,
	jurisdiction?: string
): Promise<void> {
	if (__testSkipCredentialValidationFlag) {
		return;
	}

	const endpoint = getAccountR2Endpoint(accountId, jurisdiction);
	const r2 = new S3Client({
		region: "auto",
		credentials: {
			accessKeyId,
			secretAccessKey,
		},
		endpoint,
	});

	await r2.send(new ListObjectsV2Command({ Bucket: bucketName, MaxKeys: 1 }));
}

/**
 * Confirm that a bucket exists and generate R2 credentials scoped to it for a
 * pipeline sink.
 *
 * @param complianceConfig - The compliance region for API calls.
 * @param pipelineName - The name used to label the generated credentials.
 * @param accountId - The account that owns the bucket.
 * @param bucketName - The bucket to authorize.
 * @param options - Output and jurisdiction options; see {@link AuthorizeR2BucketOptions}.
 * @returns The generated R2 service token.
 * @throws {FatalError} If the bucket doesn't exist in the given jurisdiction.
 */
export async function authorizeR2Bucket(
	complianceConfig: ComplianceConfig,
	pipelineName: string,
	accountId: string,
	bucketName: string,
	options: AuthorizeR2BucketOptions = {}
) {
	const { quiet = false, jurisdiction } = options;

	try {
		await getR2Bucket(complianceConfig, accountId, bucketName, jurisdiction);
	} catch (err) {
		if (err instanceof APIError) {
			if (err.code == 10006) {
				const where = jurisdiction
					? ` in the ${jurisdiction} jurisdiction`
					: "";
				throw new FatalError(
					`The R2 bucket [${bucketName}] doesn't exist${where}`,
					{ telemetryMessage: "pipelines r2 authorization missing bucket" }
				);
			}
		}
		throw err;
	}

	if (!quiet) {
		logger.log(`🌀 Authorizing R2 bucket "${bucketName}"`);
	}

	const serviceToken = await generateR2ServiceToken(
		accountId,
		bucketName,
		pipelineName,
		jurisdiction
	);

	// return immediately if running in a test
	if (__testSkipDelaysFlag) {
		return serviceToken;
	}

	const endpoint = getAccountR2Endpoint(accountId, jurisdiction);
	logger.debug(`Using R2 Endpoint ${endpoint}`);
	const r2 = new S3Client({
		region: "auto",
		credentials: {
			accessKeyId: serviceToken.accessKeyId,
			secretAccessKey: serviceToken.secretAccessKey,
		},
		endpoint,
	});

	// Wait for token to settle/propagate, retry up to 10 times, with 2s waits in-between errors
	if (!quiet) {
		logger.log(`🌀 Checking access to R2 bucket "${bucketName}"`);
	}
	await verifyBucketAccess(r2, bucketName);

	return serviceToken;
}

/**
 * Get the S3 API endpoint for an account's R2 buckets.
 *
 * @param accountId - The account that owns the bucket.
 * @param jurisdiction - The bucket's jurisdiction; omit for a default bucket.
 * @returns The endpoint URL, which includes the jurisdiction when one is given.
 */
export function getAccountR2Endpoint(accountId: string, jurisdiction?: string) {
	const env = getCloudflareApiEnvironmentFromEnv();
	const host = env === "staging" ? "r2-staging" : "r2";
	const subdomain = jurisdiction ? `${accountId}.${jurisdiction}` : accountId;
	return `https://${subdomain}.${host}.cloudflarestorage.com`;
}

// Parse out a transform of the form: <script>[.<entrypoint>]
export function parseTransform(spec: string) {
	const [script, entrypoint, ...rest] = spec.split(".");
	if (!script || rest.length > 0) {
		throw new Error(
			"Invalid transform: required syntax <script>[.<entrypoint>]"
		);
	}
	return {
		script,
		entrypoint: entrypoint || "Transform",
	};
}

export const basinPipelinesNamespace = createNamespace({
	metadata: {
		description: "🚰 Manage Cloudflare Pipelines",
		owner: "Product: Pipelines",
		status: "stable",
		category: "Storage & databases",
	},
});

export const pipelinesAlias = createAlias({
	aliasOf: "wrangler basin pipelines",
	metadata: {
		hidden: true,
	},
});

// Test helpers to skip delays/validation
export function __testSkipDelays() {
	__testSkipDelaysFlag = true;
}

export function __testSkipCredentialValidation() {
	__testSkipCredentialValidationFlag = true;
}
