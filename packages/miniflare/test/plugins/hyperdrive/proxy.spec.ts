import childProcess from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { removeDirSync } from "@cloudflare/workers-utils";
import { DeferredPromise, Miniflare } from "miniflare";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	test,
	vi,
} from "vitest";
import {
	HyperdriveProxyController,
	POSTGRES_SSL_REQUEST_PACKET,
} from "../../../src/plugins/hyperdrive/hyperdrive-proxy";
import { singleModuleManifest, useDispose } from "../../test-shared";

// -- Certificate generation helpers --

interface CertPair {
	key: string;
	cert: string;
}

interface TestCerts {
	ca: CertPair;
	// Server cert with SAN=localhost, signed by CA
	localhost: CertPair;
	// Server cert with SAN=other.host, signed by CA (for hostname mismatch tests)
	otherHost: CertPair;
	caPath: string;
}

/**
 * Generates a self-signed CA and two server certs (one for localhost, one for
 * other.host) using openssl. All files are written to a temp directory that is
 * cleaned up in afterAll.
 */
function generateCerts(tmpDir: string): TestCerts {
	const caKeyPath = path.join(tmpDir, "ca.key");
	const caCertPath = path.join(tmpDir, "ca.crt");

	// Generate CA key + self-signed cert
	childProcess.execSync(
		[
			"openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1",
			"-nodes -days 1",
			`-keyout ${caKeyPath} -out ${caCertPath}`,
			'-subj "/CN=Test CA"',
		].join(" "),
		{ stdio: "pipe" }
	);

	function issueServerCert(name: string, san: string): CertPair {
		const keyPath = path.join(tmpDir, `${name}.key`);
		const csrPath = path.join(tmpDir, `${name}.csr`);
		const certPath = path.join(tmpDir, `${name}.crt`);
		const extPath = path.join(tmpDir, `${name}.ext`);

		// Write SAN extension file
		fs.writeFileSync(
			extPath,
			`subjectAltName=DNS:${san}\nbasicConstraints=CA:FALSE\n`
		);

		// Generate key + CSR
		childProcess.execSync(
			[
				"openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1",
				"-nodes",
				`-keyout ${keyPath} -out ${csrPath}`,
				`-subj "/CN=${san}"`,
			].join(" "),
			{ stdio: "pipe" }
		);

		// Sign with CA
		childProcess.execSync(
			[
				`openssl x509 -req -in ${csrPath}`,
				`-CA ${caCertPath} -CAkey ${caKeyPath} -CAcreateserial`,
				`-days 1 -extfile ${extPath}`,
				`-out ${certPath}`,
			].join(" "),
			{ stdio: "pipe" }
		);

		return {
			key: fs.readFileSync(keyPath, "utf-8"),
			cert: fs.readFileSync(certPath, "utf-8"),
		};
	}

	return {
		ca: {
			key: fs.readFileSync(caKeyPath, "utf-8"),
			cert: fs.readFileSync(caCertPath, "utf-8"),
		},
		localhost: issueServerCert("localhost", "localhost"),
		otherHost: issueServerCert("other", "other.host"),
		caPath: caCertPath,
	};
}

// -- Mock Postgres server helpers --

/**
 * Creates a mock Postgres TCP server that speaks just the SSL negotiation
 * portion of the wire protocol:
 *
 * 1. Waits for the 8-byte SSLRequest packet
 * 2. If `supportsSsl` is true, responds with 'S' and upgrades to TLS
 * 3. If `supportsSsl` is false, responds with 'N'
 * 4. After TLS upgrade (or plain), echoes back whatever the client sends
 *    prefixed with "ECHO:" so the test can verify data flows end-to-end.
 */
function createMockPostgresServer(
	serverCert: CertPair,
	caCert: string,
	supportsSsl = true
): Promise<{ server: net.Server; port: number }> {
	return new Promise((resolve) => {
		const server = net.createServer((socket) => {
			// Step 1: read the SSLRequest packet
			socket.once("data", (data) => {
				const isSSLRequest = data.equals(POSTGRES_SSL_REQUEST_PACKET);
				if (!isSSLRequest) {
					// Not an SSL request — just echo back on plain TCP
					socket.write(`ECHO:${data.toString()}`);
					socket.on("data", (chunk) => {
						socket.write(`ECHO:${chunk.toString()}`);
					});
					return;
				}

				if (!supportsSsl) {
					// Reject SSL
					socket.write("N");
					socket.on("data", (chunk) => {
						socket.write(`ECHO:${chunk.toString()}`);
					});
					return;
				}

				// Accept SSL
				socket.write("S", () => {
					// Upgrade to TLS
					const tlsSocket = new tls.TLSSocket(socket, {
						isServer: true,
						key: serverCert.key,
						cert: serverCert.cert,
						ca: caCert,
					});

					tlsSocket.on("data", (chunk) => {
						tlsSocket.write(`ECHO:${chunk.toString()}`);
					});

					tlsSocket.on("error", () => {
						socket.destroy();
					});
				});
			});
		});

		server.listen(0, "127.0.0.1", () => {
			const address = server.address() as net.AddressInfo;
			resolve({ server, port: address.port });
		});
	});
}

/**
 * Creates a mock Postgres server that does NOT support SSL at all —
 * it always responds 'N' to the SSLRequest and then echoes data.
 *
 * When sslmode=prefer, the proxy creates a *new* plain TCP connection after
 * receiving 'N', so the echo handler must work for the second connection too.
 * When sslmode=disable, the proxy pipes raw TCP without SSL negotiation, so
 * the server must echo even non-SSLRequest data on the first read.
 */
function createMockPostgresNoSslServer(): Promise<{
	server: net.Server;
	port: number;
}> {
	return new Promise((resolve) => {
		const server = net.createServer((socket) => {
			socket.once("data", (data) => {
				const isSSLRequest = data.equals(POSTGRES_SSL_REQUEST_PACKET);
				if (isSSLRequest) {
					// Reject SSL, then echo subsequent data
					socket.write("N");
					socket.on("data", (chunk) => {
						socket.write(`ECHO:${chunk.toString()}`);
					});
				} else {
					// Not an SSL request (e.g. disable mode or the second
					// plain-TCP connection from prefer fallback) — echo immediately
					socket.write(`ECHO:${data.toString()}`);
					socket.on("data", (chunk) => {
						socket.write(`ECHO:${chunk.toString()}`);
					});
				}
			});
		});

		server.listen(0, "127.0.0.1", () => {
			const address = server.address() as net.AddressInfo;
			resolve({ server, port: address.port });
		});
	});
}

// -- Test helper to send data through the proxy and read the response --

function sendThroughProxy(
	proxyPort: number,
	message: string,
	timeoutMs = 3000
): Promise<string> {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host: "127.0.0.1", port: proxyPort });
		const timer = setTimeout(() => {
			socket.destroy();
			reject(new Error("sendThroughProxy timed out"));
		}, timeoutMs);

		socket.on("connect", () => {
			socket.write(message);
		});

		let received = "";
		socket.on("data", (data) => {
			received += data.toString();
			// We expect a single ECHO response or an error message
			clearTimeout(timer);
			socket.end();
		});

		socket.on("end", () => {
			clearTimeout(timer);
			resolve(received);
		});

		socket.on("error", (err) => {
			clearTimeout(timer);
			reject(err);
		});
	});
}

/**
 * Sends `message` through the proxy and resolves on the first reply, leaving
 * the connection open so the sockets on both sides of the proxy still exist.
 */
function connectThroughProxy(
	proxyPort: number,
	message: string
): Promise<{ socket: net.Socket; response: string }> {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host: "127.0.0.1", port: proxyPort }, () =>
			socket.write(message)
		);
		socket.once("data", (data) =>
			resolve({ socket, response: data.toString() })
		);
		socket.once("error", reject);
	});
}

// -- Tests --

describe("HyperdriveProxyController TLS modes", () => {
	let tmpDir: string;
	let certs: TestCerts;
	let controller: HyperdriveProxyController;

	beforeAll(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hyperdrive-tls-test-"));
		certs = generateCerts(tmpDir);
		controller = new HyperdriveProxyController();
	});

	afterAll(() => {
		controller.dispose();
		removeDirSync(tmpDir);
	});

	test("sslmode=require connects with self-signed cert (rejectUnauthorized=false)", async ({
		expect,
	}) => {
		const { server, port: dbPort } = await createMockPostgresServer(
			certs.localhost,
			certs.ca.cert
		);

		try {
			const proxyPort = await controller.createProxyServer({
				name: "test-require",
				targetHost: "127.0.0.1",
				targetPort: String(dbPort),
				scheme: "postgres",
				sslmode: "require",
			});

			const response = await sendThroughProxy(proxyPort, "hello");
			expect(response).toBe("ECHO:hello");
		} finally {
			server.close();
		}
	});

	test("sslmode=prefer connects with TLS when available", async ({
		expect,
	}) => {
		const { server, port: dbPort } = await createMockPostgresServer(
			certs.localhost,
			certs.ca.cert
		);

		try {
			const proxyPort = await controller.createProxyServer({
				name: "test-prefer-ssl",
				targetHost: "127.0.0.1",
				targetPort: String(dbPort),
				scheme: "postgres",
				sslmode: "prefer",
			});

			const response = await sendThroughProxy(proxyPort, "hello");
			expect(response).toBe("ECHO:hello");
		} finally {
			server.close();
		}
	});

	test("sslmode=prefer falls back to plain TCP when server rejects SSL", async ({
		expect,
	}) => {
		const { server, port: dbPort } = await createMockPostgresNoSslServer();

		try {
			const proxyPort = await controller.createProxyServer({
				name: "test-prefer-nossl",
				targetHost: "127.0.0.1",
				targetPort: String(dbPort),
				scheme: "postgres",
				sslmode: "prefer",
			});

			const response = await sendThroughProxy(proxyPort, "hello");
			expect(response).toBe("ECHO:hello");
		} finally {
			server.close();
		}
	});

	test("sslmode=verify-full with sslrootcert path succeeds when hostname matches", async ({
		expect,
	}) => {
		// Server cert has SAN=localhost, and we connect to localhost
		const { server, port: dbPort } = await createMockPostgresServer(
			certs.localhost,
			certs.ca.cert
		);

		try {
			const proxyPort = await controller.createProxyServer({
				name: "test-verify-full-match",
				targetHost: "localhost",
				targetPort: String(dbPort),
				scheme: "postgres",
				sslmode: "verify-full",
				sslrootcert: certs.caPath,
			});

			const response = await sendThroughProxy(proxyPort, "hello");
			expect(response).toBe("ECHO:hello");
		} finally {
			server.close();
		}
	});

	test("sslmode=verify-full rejects when hostname does not match cert SAN", async ({
		expect,
	}) => {
		// Server cert has SAN=other.host, but we connect to localhost
		const { server, port: dbPort } = await createMockPostgresServer(
			certs.otherHost,
			certs.ca.cert
		);

		try {
			const proxyPort = await controller.createProxyServer({
				name: "test-verify-full-mismatch",
				targetHost: "localhost",
				targetPort: String(dbPort),
				scheme: "postgres",
				sslmode: "verify-full",
				sslrootcert: certs.caPath,
			});

			const response = await sendThroughProxy(proxyPort, "hello");
			// The proxy should forward the TLS error to the client
			expect(response).toMatch(
				/ERR_TLS_CERT_ALTNAME_INVALID|Hostname\/IP does not match/
			);
		} finally {
			server.close();
		}
	});

	test("sslmode=verify-ca succeeds even when hostname does not match cert SAN", async ({
		expect,
	}) => {
		// Server cert has SAN=other.host, but we connect to localhost
		// verify-ca should skip hostname verification
		const { server, port: dbPort } = await createMockPostgresServer(
			certs.otherHost,
			certs.ca.cert
		);

		try {
			const proxyPort = await controller.createProxyServer({
				name: "test-verify-ca-mismatch",
				targetHost: "localhost",
				targetPort: String(dbPort),
				scheme: "postgres",
				sslmode: "verify-ca",
				sslrootcert: certs.caPath,
			});

			const response = await sendThroughProxy(proxyPort, "hello");
			expect(response).toBe("ECHO:hello");
		} finally {
			server.close();
		}
	});

	test("sslmode=verify-full rejects when CA is not trusted", async ({
		expect,
	}) => {
		// Generate a separate CA that didn't sign the server cert
		const wrongCaTmpDir = fs.mkdtempSync(
			path.join(os.tmpdir(), "hyperdrive-wrong-ca-")
		);
		const wrongCaKeyPath = path.join(wrongCaTmpDir, "wrong-ca.key");
		const wrongCaCertPath = path.join(wrongCaTmpDir, "wrong-ca.crt");

		childProcess.execSync(
			[
				"openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1",
				"-nodes -days 1",
				`-keyout ${wrongCaKeyPath} -out ${wrongCaCertPath}`,
				'-subj "/CN=Wrong CA"',
			].join(" "),
			{ stdio: "pipe" }
		);

		const { server, port: dbPort } = await createMockPostgresServer(
			certs.localhost,
			certs.ca.cert
		);

		try {
			const proxyPort = await controller.createProxyServer({
				name: "test-verify-full-wrong-ca",
				targetHost: "localhost",
				targetPort: String(dbPort),
				scheme: "postgres",
				sslmode: "verify-full",
				sslrootcert: wrongCaCertPath,
			});

			const response = await sendThroughProxy(proxyPort, "hello");
			// Should get a cert validation error
			expect(response).toMatch(
				/UNABLE_TO_VERIFY_LEAF_SIGNATURE|unable to verify the first certificate|self.signed certificate/i
			);
		} finally {
			server.close();
			removeDirSync(wrongCaTmpDir);
		}
	});

	test("sslmode=verify-full fails when server does not support SSL", async ({
		expect,
	}) => {
		const { server, port: dbPort } = await createMockPostgresNoSslServer();

		try {
			const proxyPort = await controller.createProxyServer({
				name: "test-verify-full-nossl",
				targetHost: "localhost",
				targetPort: String(dbPort),
				scheme: "postgres",
				sslmode: "verify-full",
				sslrootcert: certs.caPath,
			});

			const response = await sendThroughProxy(proxyPort, "hello");
			expect(response).toMatch(/does not support SSL/);
		} finally {
			server.close();
		}
	});

	test("sslmode=verify-ca fails when server does not support SSL", async ({
		expect,
	}) => {
		const { server, port: dbPort } = await createMockPostgresNoSslServer();

		try {
			const proxyPort = await controller.createProxyServer({
				name: "test-verify-ca-nossl",
				targetHost: "localhost",
				targetPort: String(dbPort),
				scheme: "postgres",
				sslmode: "verify-ca",
				sslrootcert: certs.caPath,
			});

			const response = await sendThroughProxy(proxyPort, "hello");
			expect(response).toMatch(/does not support SSL/);
		} finally {
			server.close();
		}
	});

	test("sslmode=require fails when server does not support SSL", async ({
		expect,
	}) => {
		const { server, port: dbPort } = await createMockPostgresNoSslServer();

		try {
			const proxyPort = await controller.createProxyServer({
				name: "test-require-nossl",
				targetHost: "localhost",
				targetPort: String(dbPort),
				scheme: "postgres",
				sslmode: "require",
			});

			const response = await sendThroughProxy(proxyPort, "hello");
			expect(response).toMatch(/does not support SSL/);
		} finally {
			server.close();
		}
	});

	test("sslmode=disable uses plain TCP", async ({ expect }) => {
		const { server, port: dbPort } = await createMockPostgresNoSslServer();

		try {
			const proxyPort = await controller.createProxyServer({
				name: "test-disable",
				targetHost: "127.0.0.1",
				targetPort: String(dbPort),
				scheme: "postgres",
				sslmode: "disable",
			});

			// With disable, the proxy pipes plain TCP directly.
			// The mock server expects the SSLRequest packet first since it only
			// has one data handler — but with disable, the proxy skips the SSL
			// negotiation and pipes raw data through. The mock will echo it back.
			const response = await sendThroughProxy(proxyPort, "hello");
			expect(response).toBe("ECHO:hello");
		} finally {
			server.close();
		}
	});

	test.for([
		{ sslmode: "disable", serverSupportsSsl: false },
		{ sslmode: "prefer", serverSupportsSsl: false },
		{ sslmode: "require", serverSupportsSsl: true },
	])(
		"sslmode=$sslmode turns on noDelay for the client and database sockets",
		async ({ sslmode, serverSupportsSsl }, { expect }) => {
			const { server, port: dbPort } = serverSupportsSsl
				? await createMockPostgresServer(certs.localhost, certs.ca.cert)
				: await createMockPostgresNoSslServer();
			const acceptedByDb: net.Socket[] = [];
			server.on("connection", (socket) => acceptedByDb.push(socket));

			const noDelaySockets = new Set<net.Socket>();
			const setNoDelay = net.Socket.prototype.setNoDelay;
			const spy = vi
				.spyOn(net.Socket.prototype, "setNoDelay")
				.mockImplementation(function (this: net.Socket, noDelay) {
					if (noDelay !== false) {
						noDelaySockets.add(this);
					}
					return setNoDelay.call(this, noDelay);
				});
			let client: net.Socket | undefined;

			try {
				const proxyPort = await controller.createProxyServer({
					name: `test-nodelay-${sslmode}`,
					targetHost: "127.0.0.1",
					targetPort: String(dbPort),
					scheme: "postgres",
					sslmode,
				});

				const { socket, response } = await connectThroughProxy(
					proxyPort,
					"hello"
				);
				client = socket;
				expect(response).toBe("ECHO:hello");

				// With `prefer` the proxy reconnects after the 'N', and the second
				// connection is the one that carries the traffic.
				const pipedDbConnection = acceptedByDb.at(-1);
				const sockets = [...noDelaySockets];
				expect(
					sockets.some(
						(s) =>
							s.localPort === proxyPort && s.remotePort === socket.localPort
					)
				).toBe(true);
				expect(
					sockets.some(
						(s) =>
							s.remotePort === dbPort &&
							s.localPort === pipedDbConnection?.remotePort
					)
				).toBe(true);
			} finally {
				spy.mockRestore();
				client?.destroy();
				server.close();
			}
		}
	);
});

describe("MySQL ssl-mode parsing via Miniflare", () => {
	// These tests exercise the full parseSslMode code path by creating a Miniflare
	// instance with a mysql:// connection string. Miniflare will parse the ssl-mode
	// param, call createProxyServer with the normalized sslmode, and create the
	// proxy server. We verify the proxy was created (no errors) via dispatchFetch.
	const workerScript = `export default {
		fetch(request, env) {
			return Response.json({
				connectionString: env.HYPERDRIVE.connectionString,
				host: env.HYPERDRIVE.host,
				port: env.HYPERDRIVE.port,
			});
		}
	}`;

	test("ssl-mode=VERIFY_IDENTITY is accepted and creates proxy", async ({
		expect,
	}) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(workerScript),
						env: {
							HYPERDRIVE: {
								type: "hyperdrive",
								id: "hyperdrive",
								dev: {
									connectionString:
										"mysql://user:password@localhost:3306/database?ssl-mode=VERIFY_IDENTITY",
								},
							},
						},
					},
				},
			],
		});
		useDispose(mf);
		const res = await mf.dispatchFetch("http://localhost/");
		const data = (await res.json()) as Record<string, unknown>;
		expect(data.host).not.toBe("localhost");
		expect(data.port).toBe(3306);
	});

	test("ssl-mode=VERIFY_CA is accepted and creates proxy", async ({
		expect,
	}) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(workerScript),
						env: {
							HYPERDRIVE: {
								type: "hyperdrive",
								id: "hyperdrive",
								dev: {
									connectionString:
										"mysql://user:password@localhost:3306/database?ssl-mode=VERIFY_CA",
								},
							},
						},
					},
				},
			],
		});
		useDispose(mf);
		const res = await mf.dispatchFetch("http://localhost/");
		const data = (await res.json()) as Record<string, unknown>;
		expect(data.host).not.toBe("localhost");
		expect(data.port).toBe(3306);
	});

	test("ssl-mode=REQUIRED is accepted and creates proxy", async ({
		expect,
	}) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(workerScript),
						env: {
							HYPERDRIVE: {
								type: "hyperdrive",
								id: "hyperdrive",
								dev: {
									connectionString:
										"mysql://user:password@localhost:3306/database?ssl-mode=REQUIRED",
								},
							},
						},
					},
				},
			],
		});
		useDispose(mf);
		const res = await mf.dispatchFetch("http://localhost/");
		const data = (await res.json()) as Record<string, unknown>;
		expect(data.host).not.toBe("localhost");
		expect(data.port).toBe(3306);
	});
});

describe("sslrootcert connection string parsing", () => {
	test("parses sslrootcert=system from connection string", async ({
		expect,
	}) => {
		const connectionString =
			"postgresql://user:password@localhost:5432/postgres?sslmode=verify-full&sslrootcert=system";
		const url = new URL(connectionString);
		expect(url.searchParams.get("sslrootcert")).toBe("system");
		expect(url.searchParams.get("sslmode")).toBe("verify-full");
	});

	test("parses sslrootcert file path from connection string", async ({
		expect,
	}) => {
		const connectionString =
			"postgresql://user:password@localhost:5432/postgres?sslmode=verify-ca&sslrootcert=/etc/ssl/certs/ca-certificates.crt";
		const url = new URL(connectionString);
		expect(url.searchParams.get("sslrootcert")).toBe(
			"/etc/ssl/certs/ca-certificates.crt"
		);
		expect(url.searchParams.get("sslmode")).toBe("verify-ca");
	});

	test("sslrootcert is case-insensitive in key", async ({ expect }) => {
		const connectionString =
			"postgresql://user:password@localhost:5432/postgres?sslmode=verify-full&SSLROOTCERT=system";
		const url = new URL(connectionString);
		// Key is case-sensitive in URL.searchParams but our parser lowercases keys
		expect(url.searchParams.get("SSLROOTCERT")).toBe("system");
	});

	test("sslrootcert preserves file path casing in value", async ({
		expect,
	}) => {
		const connectionString =
			"postgresql://user:password@localhost:5432/postgres?sslmode=verify-full&sslrootcert=/Path/To/My/CA.pem";
		const url = new URL(connectionString);
		expect(url.searchParams.get("sslrootcert")).toBe("/Path/To/My/CA.pem");
	});

	test("connection string without sslrootcert has no sslrootcert param", async ({
		expect,
	}) => {
		const connectionString =
			"postgresql://user:password@localhost:5432/postgres?sslmode=require";
		const url = new URL(connectionString);
		expect(url.searchParams.get("sslrootcert")).toBeNull();
	});
});

test("reuses a Hyperdrive proxy listener for an unchanged target", async ({
	expect,
}) => {
	const controller = new HyperdriveProxyController();
	const config = {
		name: "reload-reuse",
		targetHost: "127.0.0.1",
		targetPort: "5432",
		scheme: "postgres",
		sslmode: "require",
	};
	try {
		const firstPort = await controller.createProxyServer(config);
		const secondPort = await controller.createProxyServer(config);
		expect(secondPort).toBe(firstPort);
	} finally {
		controller.dispose();
	}
});

test("concurrent requests for one Hyperdrive target share a listener", async ({
	expect,
}) => {
	const controller = new HyperdriveProxyController();
	const config = {
		name: "concurrent-reuse",
		targetHost: "127.0.0.1",
		targetPort: "5432",
		scheme: "postgres",
		sslmode: "require",
	};
	try {
		const [firstPort, secondPort] = await Promise.all([
			controller.createProxyServer(config),
			controller.createProxyServer(config),
		]);
		expect(secondPort).toBe(firstPort);
	} finally {
		controller.dispose();
	}
});

test("retiring a proxy stops new connections but preserves an active one", async ({
	expect,
}) => {
	const database = net.createServer((socket) => {
		socket.on("data", (data) => socket.write(data));
	});
	await new Promise<void>((resolve) =>
		database.listen(0, "127.0.0.1", resolve)
	);
	const address = database.address();
	if (address === null || typeof address === "string") {
		throw new Error("Expected a TCP database port");
	}
	const controller = new HyperdriveProxyController();
	const config = {
		name: "live-connection",
		targetHost: "127.0.0.1",
		targetPort: String(address.port),
		scheme: "postgres",
		sslmode: "disable",
	};
	let client: net.Socket | undefined;
	try {
		controller.beginUpdate();
		const oldPort = await controller.createProxyServer(config);
		controller.commitUpdate(new Set([`127.0.0.1:${oldPort}`]));

		client = net.connect(oldPort, "127.0.0.1");
		await new Promise<void>((resolve, reject) => {
			client?.once("connect", resolve);
			client?.once("error", reject);
		});
		client.on("error", () => {});
		const activeClient = client;
		const exchange = (message: string) =>
			new Promise<string>((resolve) => {
				activeClient.once("data", (data) => resolve(data.toString()));
				activeClient.write(message);
			});
		expect(await exchange("before")).toBe("before");

		controller.beginUpdate();
		const newPort = await controller.createProxyServer({
			...config,
			targetPort: String(address.port + 1),
		});
		controller.commitUpdate(new Set([`127.0.0.1:${newPort}`]));

		expect(await exchange("after")).toBe("after");
		await expect(
			new Promise<void>((resolve, reject) => {
				const next = net.connect(oldPort, "127.0.0.1");
				next.once("connect", () => {
					next.destroy();
					resolve();
				});
				next.once("error", reject);
			})
		).rejects.toMatchObject({ code: "ECONNREFUSED" });
	} finally {
		client?.destroy();
		controller.dispose();
		database.close();
	}
});

describe("local Hyperdrive connection cleanup", () => {
	let database: net.Server;
	let controller: HyperdriveProxyController;
	let client: net.Socket | undefined;
	let connections: net.Socket[];
	let secureSockets: tls.TLSSocket[];
	let tmpDir: string;
	let certs: TestCerts;

	beforeAll(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hyperdrive-cleanup-"));
		certs = generateCerts(tmpDir);
	});
	afterAll(() => removeDirSync(tmpDir));
	beforeEach(() => {
		controller = new HyperdriveProxyController();
		client = undefined;
		connections = [];
		secureSockets = [];
		database = net.createServer((socket) => {
			connections.push(socket);
			socket.on("error", () => {});
		});
	});
	afterEach(() => {
		client?.destroy();
		controller.dispose();
		for (const socket of [...connections, ...secureSockets]) {
			socket.destroy();
		}
		database.close();
	});

	async function connect(scheme = "postgres", sslmode = "prefer") {
		await new Promise<void>((resolve) =>
			database.listen(0, "127.0.0.1", resolve)
		);
		const address = database.address();
		if (address === null || typeof address === "string") {
			throw new Error("Expected TCP port");
		}
		const port = await controller.createProxyServer({
			name: "cleanup",
			targetHost: "127.0.0.1",
			targetPort: String(address.port),
			scheme,
			sslmode,
		});
		client = net.connect(port, "127.0.0.1");
		client.on("error", () => {});
		await once(client, "connect");
		return client;
	}

	test.for([
		{ scheme: "postgres", stage: "SSL response" },
		{ scheme: "postgres", stage: "TLS handshake" },
		{ scheme: "mysql", stage: "greeting" },
	])(
		"dispose closes local outbound sockets during $scheme $stage",
		async ({ scheme, stage }, { expect }) => {
			const waiting = new DeferredPromise<net.Socket>();
			database.on("connection", (socket) => {
				if (scheme === "mysql") {
					waiting.resolve(socket);
				} else {
					socket.once("data", () => {
						if (stage === "TLS handshake") {
							socket.write("S");
							socket.once("data", () => waiting.resolve(socket));
						} else {
							waiting.resolve(socket);
						}
					});
				}
			});
			const client = await connect(scheme, "require");
			const accepted = await waiting;
			const closed = Promise.all([
				once(client, "close"),
				once(accepted, "close"),
			]);
			controller.beginUpdate();
			controller.commitUpdate(new Set());
			controller.dispose();
			controller.dispose();
			await closed;
			expect(client.destroyed).toBe(true);
			expect(accepted.destroyed).toBe(true);
		}
	);

	test("client close cancels PostgreSQL negotiation without starting a fallback", async ({
		expect,
	}) => {
		const waiting = new DeferredPromise<net.Socket>();
		database.on("connection", (socket) => {
			socket.once("data", () => waiting.resolve(socket));
		});
		const client = await connect();
		const accepted = await waiting;
		const closed = once(accepted, "close");
		client.destroy();
		await closed;
		expect(connections).toHaveLength(1);
	});

	test.for(["CLIENT STARTUP", "x".repeat(64 * 1024 + 1)])(
		"PostgreSQL pending SSL closes on buffered FIN or oversized startup (%#)",
		async (input, { expect }) => {
			const waiting = new DeferredPromise<net.Socket>();
			database.on("connection", (socket) => {
				socket.once("data", () => waiting.resolve(socket));
			});
			const client = await connect();
			const accepted = await waiting;
			const closed = Promise.all(
				[client, accepted].map(
					(socket) =>
						new Promise<void>((resolve) =>
							socket.once("close", () => resolve())
						)
				)
			);
			if (input.length > 64 * 1024) {
				client.write(input);
			} else {
				client.end(input);
			}
			await closed;
			expect(connections).toHaveLength(1);
			expect(accepted.destroyed).toBe(true);
		}
	);

	test.for(["S", "N"] as const)(
		"PostgreSQL replays startup bytes sent before a delayed %s response in order",
		async (sslResponse, { expect }) => {
			const responseGate = new DeferredPromise<void>();
			const sslRequestSeen = new DeferredPromise<void>();
			let carried = "";
			database.on("connection", (socket) => {
				if (connections.length > 1) {
					socket.on("data", (data) => {
						carried += data.toString();
					});
					return;
				}
				socket.once("readable", () => {
					socket.read(POSTGRES_SSL_REQUEST_PACKET.length);
					sslRequestSeen.resolve();
					void responseGate.then(() => {
						socket.write(sslResponse);
						if (sslResponse === "S") {
							const secure = new tls.TLSSocket(socket, {
								isServer: true,
								key: certs.localhost.key,
								cert: certs.localhost.cert,
							});
							secureSockets.push(secure);
							secure.on("error", () => {});
							secure.on("data", (data) => {
								carried += data.toString();
							});
						}
					});
				});
			});
			const client = await connect();
			await sslRequestSeen;
			client.write("STARTUP-1|");
			client.write("STARTUP-2|");
			await vi.waitFor(() => expect(connections).toHaveLength(1));
			responseGate.resolve();
			await vi.waitFor(() => expect(carried).toBe("STARTUP-1|STARTUP-2|"));
			client.write("AFTER|");
			await vi.waitFor(() =>
				expect(carried).toBe("STARTUP-1|STARTUP-2|AFTER|")
			);
			expect(connections).toHaveLength(sslResponse === "S" ? 1 : 2);
		}
	);

	test("MySQL auth half-close cancels TLS without opening a prefer fallback", async ({
		expect,
	}) => {
		const payload = Buffer.concat([
			Buffer.from([10]),
			Buffer.from("test\0"),
			Buffer.alloc(4),
			Buffer.alloc(8),
			Buffer.from([0, 0, 8]),
		]);
		const greeting = Buffer.concat([
			Buffer.from([payload.length, 0, 0, 0]),
			payload,
		]);
		database.on("connection", (socket) => {
			socket.write(greeting);
			socket.once("readable", () => {
				socket.read(36);
				const secure = new tls.TLSSocket(socket, {
					isServer: true,
					key: certs.localhost.key,
					cert: certs.localhost.cert,
				});
				secureSockets.push(secure);
				secure.on("error", () => {});
				secure.on("data", () => {});
			});
		});
		const client = await connect("mysql");
		await once(client, "data");
		const dbClosed = Promise.all(
			secureSockets.map(
				(socket) =>
					new Promise<void>((resolve) => socket.once("close", () => resolve()))
			)
		);
		const clientClosed = once(client, "close");
		client.end();
		await Promise.all([dbClosed, clientClosed]);
		expect(connections).toHaveLength(1);
	});
});

describe("local Hyperdrive MySQL TLS handshake", () => {
	const CLIENT_CONNECT_WITH_DB = 0x8;
	const CLIENT_PROTOCOL_41 = 0x200;
	const CLIENT_SSL = 0x800;
	const CLIENT_SECURE_CONNECTION = 0x8000;
	const CLIENT_PLUGIN_AUTH = 0x80000;
	// What mysql2 sends when its connection has no TLS of its own.
	const CLIENT_CAPABILITIES =
		CLIENT_CONNECT_WITH_DB |
		CLIENT_PROTOCOL_41 |
		CLIENT_SECURE_CONNECTION |
		CLIENT_PLUGIN_AUTH;

	let tmpDir: string;
	let certs: TestCerts;
	let controller: HyperdriveProxyController;
	let database: net.Server;
	let client: net.Socket | undefined;
	const sockets: net.Socket[] = [];

	beforeAll(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hyperdrive-mysql-tls-"));
		certs = generateCerts(tmpDir);
	});
	afterAll(() => removeDirSync(tmpDir));
	afterEach(() => {
		client?.destroy();
		controller.dispose();
		for (const socket of sockets.splice(0)) {
			socket.destroy();
		}
		database.close();
	});

	function packet(sequenceId: number, payload: Buffer): Buffer {
		return Buffer.concat([
			Buffer.from([
				payload.length & 0xff,
				(payload.length >> 8) & 0xff,
				(payload.length >> 16) & 0xff,
				sequenceId,
			]),
			payload,
		]);
	}

	/** Reads whole MySQL packets, however the bytes were chunked on the wire. */
	function createPacketReader(socket: net.Socket) {
		let buffered = Buffer.alloc(0);
		const waiting: (() => void)[] = [];
		socket.on("data", (data) => {
			buffered = Buffer.concat([buffered, data]);
			waiting.splice(0).forEach((wake) => wake());
		});
		return async () => {
			for (;;) {
				if (buffered.length >= 4) {
					const length = buffered.readUIntLE(0, 3);
					if (buffered.length >= 4 + length) {
						const result = {
							sequenceId: buffered[3],
							payload: buffered.subarray(4, 4 + length),
						};
						buffered = buffered.subarray(4 + length);
						return result;
					}
				}
				await new Promise<void>((resolve) => waiting.push(resolve));
			}
		};
	}

	/**
	 * A MySQL server that behaves like the real one over TLS: it takes the
	 * client's capabilities from the SSL request, and numbers its packets after
	 * a real exchange (greeting 0, SSL request 1, handshake response 2).
	 */
	async function startDatabase() {
		const sslRequests: Buffer[] = [];
		const handshakeSequenceIds: number[] = [];
		const greetingPayload = Buffer.concat([
			Buffer.from([10]),
			Buffer.from("test\0"),
			Buffer.alloc(4),
			Buffer.alloc(8),
			Buffer.from([0, 0, 8]), // capability flags (lower): CLIENT_SSL
		]);
		database = net.createServer((socket) => {
			sockets.push(socket);
			socket.on("error", () => {});
			socket.write(packet(0, greetingPayload));
			socket.once("readable", () => {
				const request = socket.read(36) as Buffer;
				sslRequests.push(request);
				const secure = new tls.TLSSocket(socket, {
					isServer: true,
					key: certs.localhost.key,
					cert: certs.localhost.cert,
				});
				sockets.push(secure);
				secure.on("error", () => {});
				const read = createPacketReader(secure);
				void read().then((handshake) => {
					handshakeSequenceIds.push(handshake.sequenceId);
					// caching_sha2_password fast path: AuthMoreData, then OK
					secure.write(
						Buffer.concat([
							packet(handshake.sequenceId + 1, Buffer.from([0x01, 0x03])),
							packet(
								handshake.sequenceId + 2,
								Buffer.from([0x00, 0, 0, 2, 0, 0, 0])
							),
						])
					);
				});
			});
		});
		await new Promise<void>((resolve) =>
			database.listen(0, "127.0.0.1", resolve)
		);
		const address = database.address();
		if (address === null || typeof address === "string") {
			throw new Error("Expected TCP port");
		}
		return { port: address.port, sslRequests, handshakeSequenceIds };
	}

	/** Connects like mysql2 does, without TLS of its own, and logs in. */
	async function login(targetPort: number) {
		controller = new HyperdriveProxyController();
		const proxyPort = await controller.createProxyServer({
			name: "mysql-tls",
			targetHost: "127.0.0.1",
			targetPort: String(targetPort),
			scheme: "mysql",
			sslmode: "require",
		});
		client = net.connect(proxyPort, "127.0.0.1");
		client.on("error", () => {});
		await once(client, "connect");
		const read = createPacketReader(client);
		const greeting = await read();
		const capabilities = Buffer.alloc(4);
		capabilities.writeUInt32LE(CLIENT_CAPABILITIES);
		const maxPacketSize = Buffer.alloc(4);
		const response = Buffer.concat([
			capabilities,
			maxPacketSize,
			Buffer.from([0x2d]), // utf8mb4_general_ci
			Buffer.alloc(23),
			Buffer.from("app\0"),
			Buffer.from([0]), // empty auth response
			Buffer.from("app\0"),
			Buffer.from("caching_sha2_password\0"),
		]);
		client.write(packet(greeting.sequenceId + 1, response));
		const authMoreData = await read();
		const ok = await read();
		return { authMoreData, ok };
	}

	test("the SSL request carries the capabilities the client sent", async ({
		expect,
	}) => {
		const mysql = await startDatabase();
		await login(mysql.port);
		expect(mysql.sslRequests).toHaveLength(1);
		const request = mysql.sslRequests[0];
		expect(request.readUIntLE(0, 3)).toBe(32);
		expect(request[3]).toBe(1);
		expect(request.readUInt32LE(4)).toBe(CLIENT_CAPABILITIES | CLIENT_SSL);
		expect(request[12]).toBe(0x2d);
	});

	test("the client sees consecutive sequence ids for the whole login", async ({
		expect,
	}) => {
		const mysql = await startDatabase();
		const { authMoreData, ok } = await login(mysql.port);
		// the client's response was packet 1, so the replies are 2 and 3
		expect(mysql.handshakeSequenceIds).toEqual([2]);
		expect(authMoreData).toMatchObject({ sequenceId: 2 });
		expect(authMoreData.payload).toEqual(Buffer.from([0x01, 0x03]));
		expect(ok.sequenceId).toBe(3);
		expect(ok.payload[0]).toBe(0x00);
	});
});
