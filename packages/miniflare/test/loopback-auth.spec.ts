import net from "node:net";
import { Response as MiniflareResponse } from "miniflare";
import { describe, vi } from "vitest";
import WebSocket from "ws";
import { CoreHeaders } from "../src/workers/core/constants";
import { disposeWithRetry } from "./test-shared";
import { test } from "./test-shared/control-plane-auth";

async function webSocketStatus(url: string): Promise<number> {
	return new Promise((resolve, reject) => {
		const socket = new WebSocket(url);
		socket.once("unexpected-response", (_request, response) => {
			response.resume();
			resolve(response.statusCode ?? 0);
			socket.terminate();
		});
		socket.once("error", reject);
		socket.once("open", () => {
			socket.close();
			reject(new Error("Unauthenticated WebSocket upgrade succeeded"));
		});
	});
}

/**
 * Sends a GET with an explicit Host header (fetch() does not allow setting it)
 * and resolves with the response status code.
 */
async function rawGetStatus(url: string, host: string): Promise<number> {
	const { hostname, port, pathname, search } = new URL(url);
	return new Promise((resolve, reject) => {
		let received = "";
		const socket = net.connect(Number(port), hostname, () => {
			socket.write(
				`GET ${pathname}${search} HTTP/1.1\r\nHost: ${host}:${port}\r\nX-Resolve-Method: import\r\nConnection: close\r\n\r\n`
			);
		});
		socket.setEncoding("utf8");
		socket.on("data", (chunk: string) => (received += chunk));
		socket.once("error", reject);
		socket.once("end", () => {
			socket.end();
			resolve(Number(received.split(" ", 2)[1]));
		});
	});
}

/**
 * Sends a raw WebSocket upgrade request to `url`, and resolves with everything
 * the server sent once it closes the connection.
 */
async function rawUpgradeResponse(url: string): Promise<string> {
	const { hostname, port, pathname } = new URL(url);
	return new Promise((resolve, reject) => {
		let received = "";
		const socket = net.connect(Number(port), hostname, () => {
			socket.write(
				`GET ${pathname} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`
			);
		});
		socket.setEncoding("utf8");
		socket.on("data", (chunk: string) => (received += chunk));
		socket.once("error", reject);
		socket.once("end", () => {
			socket.end();
			resolve(received);
		});
	});
}

describe("loopback authentication", { concurrent: false }, () => {
	test("closes the connection after refusing a WebSocket upgrade", async ({
		expect,
		start,
	}) => {
		const { info } = await start();
		const response = await rawUpgradeResponse(
			`${info.loopbackUrl}/core/dev-registry`
		);
		expect(response).toMatch(/^HTTP\/1\.1 403 /);
		expect(response.toLowerCase()).toContain("connection: close\r\n");
	});

	test("rejects a loopback credential from a disposed runtime", async ({
		expect,
		start,
	}) => {
		const first = await start();
		const second = await start();
		expect(first.info.loopbackSecret).not.toBe(second.info.loopbackSecret);
		await disposeWithRetry(first.mf);
		const response = await fetch(
			`${second.info.loopbackUrl}/core/dev-registry`,
			{
				method: "POST",
				headers: { [CoreHeaders.LOOPBACK_SECRET]: first.info.loopbackSecret },
				body: "{}",
			}
		);
		expect(response.status).toBe(403);
		await response.text();
	});

	test("protects loopback discovery, custom services, browser control, and upgrades", async ({
		expect,
		start,
	}) => {
		const fallback = vi.fn(() => new MiniflareResponse("module"));
		const { mf, info } = await start({
			unsafeModuleFallbackService: fallback,
		});
		for (const pathname of [
			"/core/dev-registry",
			"/core/public-url",
			"/browser/sessionIds",
			"/core/do-storage/test/test",
		]) {
			for (const headers of [
				{},
				{
					[CoreHeaders.LOOPBACK_SECRET]: "unknown",
					[CoreHeaders.CUSTOM_NODE_SERVICE]: "0/n/test",
					"X-Resolve-Method": "import",
				},
			]) {
				const response = await fetch(
					`${info.loopbackUrl}${pathname}?specifier=module`,
					{
						headers,
					}
				);
				expect(response.status).toBe(403);
				await response.text();
			}
		}
		expect(fallback).not.toHaveBeenCalled();
		// A rebound DNS name reaches the same socket but must not reach the
		// unauthenticated module-fallback route.
		expect(
			await rawGetStatus(
				`${info.loopbackUrl}/?specifier=module`,
				"rebind.example.com"
			)
		).toBe(403);
		expect(fallback).not.toHaveBeenCalled();
		expect(
			await webSocketStatus(
				`${info.loopbackUrl.replace("http:", "ws:")}/core/dev-registry`
			)
		).toBe(403);
		const authorized = await fetch(`${info.loopbackUrl}/core/dev-registry`, {
			headers: { [CoreHeaders.LOOPBACK_SECRET]: info.loopbackSecret },
		});
		expect(authorized.status).toBe(200);
		const metadata = await authorized.text();
		expect(metadata).not.toContain(info.registrySecret);
		expect(metadata).not.toContain(info.loopbackSecret);
		// Exercise legitimate workerd-to-Node loopback traffic as well.
		expect(await (await mf.dispatchFetch("http://localhost/")).text()).toBe(
			"ok"
		);
	});
});
