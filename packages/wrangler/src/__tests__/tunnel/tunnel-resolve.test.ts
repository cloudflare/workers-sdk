import {
	APIError,
	resolveNamedTunnel as resolveNamedTunnelWithCredentials,
} from "@cloudflare/workers-utils";
import { http, HttpResponse } from "msw";
import { describe, it, vi } from "vitest";
import { resolveNamedTunnel, resolveTunnelId } from "../../tunnel/client";
import * as user from "../../user";
import { mockApiToken } from "../helpers/mock-account-id";
import { createFetchResult, msw } from "../helpers/msw";

vi.mock("@cloudflare/workers-utils", async (importOriginal) => ({
	...(await importOriginal<typeof import("@cloudflare/workers-utils")>()),
	resolveNamedTunnel: vi.fn(),
}));

describe("resolveTunnelId", () => {
	mockApiToken();

	it("returns UUID input without calling API", async ({ expect }) => {
		await expect(
			resolveTunnelId({}, "account", "f70ff985-a4ef-4643-bbbc-4a0ed4fc8415")
		).resolves.toBe("f70ff985-a4ef-4643-bbbc-4a0ed4fc8415");
	});

	it("stops a filtered tunnel lookup at the first empty page", async ({
		expect,
	}) => {
		const id = "11111111-1111-4111-8111-111111111111";
		const name = "my-tunnel";
		const pages: number[] = [];
		msw.use(
			http.get("*/accounts/account/cfd_tunnel", ({ request }) => {
				const { searchParams } = new URL(request.url);
				expect(searchParams.get("name")).toBe(name);
				expect(searchParams.get("is_deleted")).toBe("false");
				const page = Number(searchParams.get("page"));
				pages.push(page);
				const tunnels = page === 1 ? [{ id, name }] : [];
				return HttpResponse.json(
					createFetchResult(tunnels, true, [], [], {
						page,
						per_page: 20,
						count: tunnels.length,
						total_count: 200,
					})
				);
			})
		);

		await expect(resolveTunnelId({}, "account", name)).resolves.toBe(id);
		expect(pages).toEqual([1, 2]);
	});

	it("resolves a named tunnel target from matching ingress rules", async ({
		expect,
	}) => {
		const requireAuthSpy = vi.spyOn(user, "requireAuth");
		vi.mocked(resolveNamedTunnelWithCredentials).mockResolvedValue({
			hostnames: ["dev.example.com"],
			token: "TOKEN",
		});

		await expect(
			resolveNamedTunnel("my-tunnel", new URL("http://localhost:8787"), {
				accountId: "account",
				complianceRegion: undefined,
			})
		).resolves.toEqual({
			hostnames: ["dev.example.com"],
			token: "TOKEN",
		});
		expect(requireAuthSpy).toHaveBeenCalledWith({
			account_id: "account",
			compliance_region: undefined,
		});
		expect(resolveNamedTunnelWithCredentials).toHaveBeenCalledWith(
			"my-tunnel",
			expect.any(URL),
			{
				accountId: "account",
				apiToken: { apiToken: "some-api-token" },
				complianceRegion: undefined,
				logger: expect.any(Object),
				userAgent: expect.stringMatching(/^wrangler\//),
			}
		);
	});

	it("preserves the API error and retry delay when named tunnel lookup is rate limited", async ({
		expect,
	}) => {
		const error = new APIError({
			text: "A request to the Cloudflare API failed.",
			telemetryMessage: false,
			status: 429,
			retryAfterMs: 42_000,
		});
		vi.mocked(resolveNamedTunnelWithCredentials).mockRejectedValueOnce(error);

		await expect(
			resolveNamedTunnel("my-tunnel", new URL("http://localhost:8787"), {
				accountId: "account",
				complianceRegion: undefined,
			})
		).rejects.toBe(error);
	});

	it("shows API token guidance for named tunnel permission errors", async ({
		expect,
	}) => {
		for (const status of [401, 403]) {
			vi.mocked(resolveNamedTunnelWithCredentials).mockRejectedValueOnce(
				new APIError({
					text: "A request to the Cloudflare API failed.",
					telemetryMessage: "test tunnel api error",
					status,
				})
			);

			await expect(
				resolveNamedTunnel("my-tunnel", new URL("http://localhost:8787"), {
					accountId: "account",
					complianceRegion: undefined,
				})
			).rejects.toThrow(
				"Cloudflare Tunnel commands require API token authentication with tunnel permissions."
			);
		}
	});
});
