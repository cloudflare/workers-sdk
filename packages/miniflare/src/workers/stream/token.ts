import { Buffer } from "node:buffer";
import { z } from "miniflare:zod";
import { BadRequestError } from "./errors";

const MAX_TOKEN_LIFETIME_SECONDS = 24 * 60 * 60;
const DEFAULT_TOKEN_WINDOW_SECONDS = 60 * 60;
const LOCAL_SIGNING_KEY_ID = "local-mode-key";
// Local tokens are never verified, so they carry a fixed placeholder instead
// of a real RS256 signature.
const LOCAL_SIGNATURE = "local-mode-signature";

const AccessRuleActionSchema = z.enum(["allow", "block"]);

// Mirrors the access rule codecs used by Stream's production token signer:
// unknown properties are stripped, `ip` entries must be IPs or CIDRs, and
// legacy `ip.src.country` is accepted alongside `ip.geoip.country`.
const AccessRuleSchema = z.union([
	z.object({ type: z.literal("any"), action: AccessRuleActionSchema }),
	z.object({
		type: z.literal("ip.src"),
		action: AccessRuleActionSchema,
		ip: z.array(z.union([z.cidrv4(), z.cidrv6(), z.ipv4(), z.ipv6()])),
	}),
	z.object({
		type: z.enum(["ip.geoip.country", "ip.src.country"]),
		action: AccessRuleActionSchema,
		country: z.array(z.string()),
	}),
]);

const AccessRulesSchema = z.array(AccessRuleSchema);

function isValidBase64(value: string): boolean {
	try {
		atob(value);
		return true;
	} catch {
		return false;
	}
}

function timestampSchema(field: string) {
	const message = `${field} must be a valid Date or Unix timestamp`;
	return z
		.union([z.date(), z.number()], { error: message })
		.transform((value) =>
			value instanceof Date ? value.getTime() / 1000 : value
		)
		.refine(Number.isFinite, { error: message });
}

const SigningKeySchema = z.object(
	{
		id: z
			.string({ error: "signingKey requires both id and pem" })
			.min(1, { error: "signingKey requires both id and pem" }),
		pem: z
			.string({ error: "signingKey requires both id and pem" })
			.refine((value) => value.trim().length > 0, {
				error: "signingKey requires both id and pem",
			})
			.refine(isValidBase64, {
				error: "signingKey.pem must be base64 encoded",
			}),
	},
	{ error: "signingKey requires both id and pem" }
);

const FlagsSchema = z.object(
	{
		original: z
			.boolean({ error: "flags.original must be a boolean" })
			.optional(),
	},
	{ error: "flags must be an object" }
);

const TokenOptionsSchema = z
	.object(
		{
			signingKey: SigningKeySchema.optional(),
			expiresAt: timestampSchema("expiresAt").optional(),
			notBefore: timestampSchema("notBefore").optional(),
			downloadable: z
				.boolean({ error: "downloadable must be a boolean" })
				.optional(),
			accessRules: AccessRulesSchema.optional(),
			flags: FlagsSchema.optional(),
		},
		{ error: "options must be an object" }
	)
	.optional()
	.transform((value) => value ?? {});

type StreamTokenPayload = {
	sub: string;
	kid: string;
	exp: number;
	nbf: number;
	accessRules?: z.infer<typeof AccessRulesSchema>;
	downloadable?: true;
	flags?: { original?: boolean };
};

/**
 * Builds a Stream signed URL token for local development.
 *
 * Validation and claims match the production Stream binding. The token has the
 * same header and payload shape as production, but its signature is a
 * placeholder because local playback never verifies it.
 *
 * @param videoId The video the token grants access to.
 * @param options The token options passed to `generateToken()`.
 * @param nowSeconds The current time as a Unix timestamp in seconds.
 * @returns A JWT-shaped token string.
 * @throws {BadRequestError} if the options are invalid.
 */
export function buildLocalSignedToken(
	videoId: string,
	options: StreamSignedTokenOptions | undefined,
	nowSeconds: number
): string {
	const parsed = TokenOptionsSchema.safeParse(options);
	if (!parsed.success) {
		const firstIssue = parsed.error.issues[0];
		if (firstIssue?.path[0] === "accessRules") {
			throw new BadRequestError(
				`invalid accessRules: ${z.prettifyError(parsed.error)}`
			);
		}
		throw new BadRequestError(firstIssue?.message ?? "Invalid token options");
	}

	const opts = parsed.data;
	const expiresRaw =
		opts.expiresAt ?? nowSeconds + DEFAULT_TOKEN_WINDOW_SECONDS;
	const notBeforeRaw =
		opts.notBefore ?? nowSeconds - DEFAULT_TOKEN_WINDOW_SECONDS;

	if (expiresRaw <= nowSeconds) {
		throw new BadRequestError("expiresAt must be in the future");
	}
	if (expiresRaw > nowSeconds + MAX_TOKEN_LIFETIME_SECONDS) {
		throw new BadRequestError("expiresAt must be within 24 hours");
	}

	// JWT exp/nbf claims are integer seconds
	const expires = Math.floor(expiresRaw);
	const notBefore = Math.floor(notBeforeRaw);
	if (notBefore >= expires) {
		throw new BadRequestError("notBefore must be before expiresAt");
	}

	const keyId = opts.signingKey?.id ?? LOCAL_SIGNING_KEY_ID;
	const payload: StreamTokenPayload = {
		sub: videoId,
		kid: keyId,
		exp: expires,
		nbf: notBefore,
		...(opts.accessRules !== undefined && { accessRules: opts.accessRules }),
		...(opts.downloadable === true && { downloadable: true }),
		...(opts.flags !== undefined && { flags: opts.flags }),
	};

	return [
		encodeSegment({ alg: "RS256", kid: keyId }),
		encodeSegment(payload),
		Buffer.from(LOCAL_SIGNATURE).toString("base64url"),
	].join(".");
}

function encodeSegment(value: object): string {
	return Buffer.from(JSON.stringify(value)).toString("base64url");
}
