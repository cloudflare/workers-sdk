import { afterAll, beforeAll, describe, test } from "vitest";
import { disposeWithRetry, useDispose } from "../../test-shared";
import {
	createMiniflare,
	FAKE_TIME_START,
	getStreamObjectControl,
	sendCmdToWorker,
	uploadTestVideo,
} from "./helpers";
import type { StreamVideo as Video } from "@cloudflare/workers-types";
import type { Miniflare } from "miniflare";

type TokenParts = {
	header: Record<string, unknown>;
	payload: Record<string, unknown>;
};

function decodeToken(token: string): TokenParts {
	const [header, payload] = token.split(".");
	return {
		header: JSON.parse(Buffer.from(header, "base64url").toString()),
		payload: JSON.parse(Buffer.from(payload, "base64url").toString()),
	};
}

describe("Stream signed tokens", () => {
	const NOW_SECONDS = FAKE_TIME_START / 1000;

	let mf: Miniflare;
	let video: Video;

	beforeAll(async () => {
		mf = createMiniflare();
		video = await uploadTestVideo(mf);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);
	});

	afterAll(async () => {
		await disposeWithRetry(mf);
	});

	test("generates a JWT-shaped token with default claims", async ({
		expect,
	}) => {
		const token = (await sendCmdToWorker(mf, "video.generateToken", {
			id: video.id,
		})) as string;

		expect(token.split(".")).toHaveLength(3);
		const { header, payload } = decodeToken(token);
		expect(header).toEqual({ alg: "RS256", kid: "local-mode-key" });
		expect(payload).toEqual({
			sub: video.id,
			kid: "local-mode-key",
			exp: NOW_SECONDS + 3600,
			nbf: NOW_SECONDS - 3600,
		});
	});

	test("includes options in the token claims", async ({ expect }) => {
		const token = (await sendCmdToWorker(mf, "video.generateToken", {
			id: video.id,
			options: {
				signingKey: { id: "customer-key", pem: btoa("fake pem") },
				expiresAt: new Date((NOW_SECONDS + 600) * 1000),
				notBefore: NOW_SECONDS - 60.5,
				downloadable: true,
				accessRules: [
					{ type: "ip.src", action: "allow", ip: ["10.0.0.0/8", "::1"] },
					{ type: "ip.geoip.country", action: "block", country: ["US"] },
					{ type: "any", action: "block", unknown: true },
				],
				flags: { original: true },
			},
		})) as string;

		const { header, payload } = decodeToken(token);
		expect(header.kid).toBe("customer-key");
		expect(payload).toEqual({
			sub: video.id,
			kid: "customer-key",
			exp: NOW_SECONDS + 600,
			nbf: Math.floor(NOW_SECONDS - 60.5),
			downloadable: true,
			accessRules: [
				{ type: "ip.src", action: "allow", ip: ["10.0.0.0/8", "::1"] },
				{ type: "ip.geoip.country", action: "block", country: ["US"] },
				{ type: "any", action: "block" },
			],
			flags: { original: true },
		});
	});

	test("omits downloadable when false", async ({ expect }) => {
		const token = (await sendCmdToWorker(mf, "video.generateToken", {
			id: video.id,
			options: { downloadable: false },
		})) as string;

		expect(decodeToken(token).payload).not.toHaveProperty("downloadable");
	});

	test("rejects sub-second expiresAt that floors to the past", async ({
		expect,
	}) => {
		const subSecondMf = createMiniflare();
		useDispose(subSecondMf);
		const subSecondVideo = await uploadTestVideo(subSecondMf);
		const object = await getStreamObjectControl(subSecondMf);
		await object.enableFakeTimers(FAKE_TIME_START + 500);

		await expect(
			sendCmdToWorker(subSecondMf, "video.generateToken", {
				id: subSecondVideo.id,
				options: { expiresAt: new Date(FAKE_TIME_START + 700) },
			})
		).rejects.toThrow("expiresAt must be in the future");
	});

	test("accepts expiresAt equal to now", async ({ expect }) => {
		const token = (await sendCmdToWorker(mf, "video.generateToken", {
			id: video.id,
			options: { expiresAt: NOW_SECONDS },
		})) as string;

		expect(decodeToken(token).payload.exp).toBe(NOW_SECONDS);
	});

	test.for([
		{
			name: "expiresAt in the past",
			options: { expiresAt: NOW_SECONDS - 1 },
			message: "expiresAt must be in the future",
		},
		{
			name: "expiresAt before default notBefore",
			options: { expiresAt: NOW_SECONDS - 7200 },
			message: "notBefore must be before expiresAt",
		},
		{
			name: "expiresAt more than 24 hours away",
			options: { expiresAt: NOW_SECONDS + 24 * 3600 + 1 },
			message: "expiresAt must be within 24 hours",
		},
		{
			name: "notBefore not before expiresAt",
			options: { expiresAt: NOW_SECONDS + 60, notBefore: NOW_SECONDS + 60 },
			message: "notBefore must be before expiresAt",
		},
		{
			name: "non-numeric expiresAt",
			options: { expiresAt: "tomorrow" },
			message: "expiresAt must be a valid Date or Unix timestamp",
		},
		{
			name: "invalid Date expiresAt",
			options: { expiresAt: new Date(NaN) },
			message: "expiresAt must be a valid Date or Unix timestamp",
		},
		{
			name: "non-boolean downloadable",
			options: { downloadable: "yes" },
			message: "downloadable must be a boolean",
		},
		{
			name: "invalid IP access rule",
			options: {
				accessRules: [{ type: "ip.src", action: "allow", ip: ["not-an-ip"] }],
			},
			message: "invalid accessRules",
		},
		{
			name: "unknown access rule action",
			options: { accessRules: [{ type: "any", action: "maybe" }] },
			message: "invalid accessRules",
		},
		{
			name: "null options",
			options: null,
			message: "options must be an object",
		},
		{
			name: "null signingKey",
			options: { signingKey: null },
			message: "signingKey requires both id and pem",
		},
		{
			name: "signingKey without pem",
			options: { signingKey: { id: "customer-key" } },
			message: "signingKey requires both id and pem",
		},
		{
			name: "signingKey with whitespace-only pem",
			options: { signingKey: { id: "customer-key", pem: "   " } },
			message: "signingKey requires both id and pem",
		},
		{
			name: "signingKey with non-base64 pem",
			options: { signingKey: { id: "customer-key", pem: "not base64!" } },
			message: "signingKey.pem must be base64 encoded",
		},
		{
			name: "null flags",
			options: { flags: null },
			message: "flags must be an object",
		},
		{
			name: "non-boolean flags.original",
			options: { flags: { original: "yes" } },
			message: "flags.original must be a boolean",
		},
	])("rejects $name", async ({ options, message }, { expect }) => {
		await expect(
			sendCmdToWorker(mf, "video.generateToken", { id: video.id, options })
		).rejects.toThrow(message);
	});

	test("generate token for non-existent video throws", async ({ expect }) => {
		await expect(
			sendCmdToWorker(mf, "video.generateToken", {
				id: "00000000-0000-0000-0000-000000000000",
			})
		).rejects.toThrow("Video not found");
	});
});
