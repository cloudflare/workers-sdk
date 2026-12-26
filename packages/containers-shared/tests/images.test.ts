import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { startContainerBuild } from "../src/build";
import { ExternalRegistryKind } from "../src/client/models/ExternalRegistryKind";
import {
	getAndValidateRegistryType,
	getEgressInterceptorPlatform,
	isCloudflareRegistryImage,
	prepareContainerImagesForDev,
	pullEgressInterceptorImage,
	pullImage,
	resolveImageName,
	validateAndEncodeGarKey,
} from "../src/images";
import { dockerLoginImageRegistry } from "../src/login";
import { runDockerCmd, verifyDockerInstalled } from "../src/utils";

vi.mock("../src/build", () => ({ startContainerBuild: vi.fn() }));

vi.mock("../src/login", () => ({
	dockerLoginImageRegistry: vi.fn(),
}));

vi.mock("../src/utils", () => ({
	verifyDockerInstalled: vi.fn(),
	runDockerCmd: vi.fn(() => ({
		abort: vi.fn(),
		ready: Promise.resolve({ aborted: false }),
		then: (resolve: () => void) => {
			resolve();
		},
	})),
}));

describe("isCloudflareRegistryImage", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("recognizes managed registry, jurisdictional registry, and shorthand references", ({
		expect,
	}) => {
		for (const [image, isManaged] of [
			["image:tag", true],
			["registry.cloudflare.com/image:tag", true],
			["frm.registry.cloudflare.com/account/image:tag", true],
			["us.registry.cloudflare.com/image:tag", true],
			["eu.registry.cloudflare.com/image:tag", true],
			["frm.registry.cloudflare.com/image:tag", true],
			["docker.io/example/image:tag", false],
			["localhost:5000/image:tag", false],
		] as const) {
			expect(isCloudflareRegistryImage(image)).toBe(isManaged);
		}
	});

	it("does not recognize jurisdictional registries outside public production", ({
		expect,
	}) => {
		expect(
			isCloudflareRegistryImage("us.registry.cloudflare.com/image:tag", {
				compliance_region: "fedramp_high",
			})
		).toBe(false);
		vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
		expect(
			isCloudflareRegistryImage("eu.registry.cloudflare.com/image:tag")
		).toBe(false);
	});
});

describe("resolveImageName", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it.for([
		"us.registry.cloudflare.com",
		"eu.registry.cloudflare.com",
		"frm.registry.cloudflare.com",
	])(
		"resolves account namespaces for jurisdictional registry %s",
		(domain, { expect }) => {
			expect(resolveImageName("some-account-id", `${domain}/app:latest`)).toBe(
				`${domain}/some-account-id/app:latest`
			);
			expect(
				resolveImageName(
					"some-account-id",
					`${domain}/some-account-id/app:latest`
				)
			).toBe(`${domain}/some-account-id/app:latest`);
			expect(
				resolveImageName(
					"some-account-id",
					`${domain}/some-account-id/app@sha256:${"a".repeat(64)}`
				)
			).toBe(`${domain}/some-account-id/app@sha256:${"a".repeat(64)}`);
			expect(() =>
				resolveImageName(
					"some-account-id",
					`${domain}/${"a".repeat(32)}/app:latest`
				)
			).toThrow(/does not belong to your account/);
		}
	);

	it("passes through jurisdictional registries unchanged in FedRAMP High", ({
		expect,
	}) => {
		expect(
			resolveImageName("some-account-id", "us.registry.cloudflare.com/app:v1", {
				compliance_region: "fedramp_high",
			})
		).toBe("us.registry.cloudflare.com/app:v1");
	});
});

describe("getEgressInterceptorPlatform", () => {
	beforeEach(() => {
		vi.unstubAllEnvs();
	});

	it("does not force a platform by default", ({ expect }) => {
		expect(getEgressInterceptorPlatform()).toBeUndefined();
	});

	it("allows overriding the platform", ({ expect }) => {
		vi.stubEnv("MINIFLARE_CONTAINER_EGRESS_IMAGE_PLATFORM", "linux/s390x");

		expect(getEgressInterceptorPlatform()).toBe("linux/s390x");
	});
});

describe("pullEgressInterceptorImage", () => {
	beforeEach(() => {
		vi.unstubAllEnvs();
		vi.mocked(runDockerCmd).mockClear();
	});

	it("pulls the egress interceptor image without forcing a platform by default", async ({
		expect,
	}) => {
		vi.stubEnv("MINIFLARE_CONTAINER_EGRESS_IMAGE", "proxy-everything:test");

		await pullEgressInterceptorImage("docker");

		expect(runDockerCmd).toHaveBeenCalledWith("docker", [
			"pull",
			"proxy-everything:test",
		]);
	});

	it("pulls the egress interceptor image for the configured platform", async ({
		expect,
	}) => {
		vi.stubEnv("MINIFLARE_CONTAINER_EGRESS_IMAGE", "proxy-everything:test");
		vi.stubEnv("MINIFLARE_CONTAINER_EGRESS_IMAGE_PLATFORM", "linux/arm64");

		await pullEgressInterceptorImage("docker");

		expect(runDockerCmd).toHaveBeenCalledWith("docker", [
			"pull",
			"proxy-everything:test",
			"--platform",
			"linux/arm64",
		]);
	});
});

describe("pullImage", () => {
	it("does not retag a Build Output reference pulled under its final name", async ({
		expect,
	}) => {
		vi.mocked(runDockerCmd).mockClear();
		const image = "registry.example.com/project/image@sha256:abc";

		const pull = await pullImage(
			"docker",
			{
				class_name: "Container",
				image_uri: image,
				image_tag: image,
			},
			{ info: vi.fn(), warn: vi.fn(), error: vi.fn() },
			undefined,
			"test registry configure"
		);
		await pull.ready;

		expect(runDockerCmd).toHaveBeenCalledExactlyOnceWith("docker", [
			"pull",
			image,
			"--platform",
			"linux/amd64",
		]);
	});

	it("fails when FedRAMP Moderate registry credentials are unavailable", async ({
		expect,
	}) => {
		vi.mocked(dockerLoginImageRegistry).mockRejectedValueOnce(
			new Error("no credentials")
		);
		const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
		const image = `frm.registry.cloudflare.com/account/image@sha256:${"a".repeat(64)}`;

		await expect(
			pullImage(
				"docker",
				{ class_name: "Container", image_uri: image, image_tag: image },
				logger,
				undefined,
				"test registry configure"
			)
		).rejects.toThrow("no credentials");
		expect(dockerLoginImageRegistry).toHaveBeenCalledWith(
			"docker",
			"frm.registry.cloudflare.com"
		);
		expect(logger.warn).not.toHaveBeenCalled();
	});
	it.for([
		"us.registry.cloudflare.com",
		"eu.registry.cloudflare.com",
		"frm.registry.cloudflare.com",
	])(
		"treats %s as a managed registry and rethrows login errors",
		async (domain, { expect }) => {
			vi.mocked(dockerLoginImageRegistry).mockRejectedValueOnce(
				new Error("credentials failed")
			);
			const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

			await expect(
				pullImage(
					"docker",
					{
						class_name: "Container",
						image_uri: `${domain}/account/app:latest`,
						image_tag: "cloudflare-dev/container:tag",
					},
					logger,
					undefined,
					"wrangler containers registries configure"
				)
			).rejects.toThrow("credentials failed");

			expect(dockerLoginImageRegistry).toHaveBeenCalledWith("docker", domain);
			expect(logger.warn).not.toHaveBeenCalled();
		}
	);
});

const garDomain = "us-central1-docker.pkg.dev";
const clientEmail = "wrangler-test@test-project.iam.gserviceaccount.com";
const serviceAccountKey = JSON.stringify({
	type: "service_account",
	project_id: "test-project",
	private_key_id: "test-key-id",
	private_key: "fake-private-key",
	client_email: clientEmail,
	client_id: "123456789",
});

describe("getAndValidateRegistryType - GAR", () => {
	it("recognizes a *-docker.pkg.dev domain as GAR", ({ expect }) => {
		const gar = getAndValidateRegistryType(garDomain);
		expect(gar.type).toBe(ExternalRegistryKind.GAR);
		expect(gar.name).toBe("Google Artifact Registry");
		expect(gar.secretType).toBe("Google Service Account JSON Key");
	});

	const validGarDomains = [
		"us-docker.pkg.dev",
		"us-central1-docker.pkg.dev",
		"europe-west1-docker.pkg.dev",
		"asia-docker.pkg.dev",
		"northamerica-northeast1-docker.pkg.dev",
		"a-docker.pkg.dev",
	];
	for (const domain of validGarDomains) {
		it(`recognizes ${domain} as GAR`, ({ expect }) => {
			expect(getAndValidateRegistryType(domain).type).toBe(
				ExternalRegistryKind.GAR
			);
		});
	}

	const invalidGarDomains = [
		"gcr.io",
		"us.gcr.io",
		"docker.pkg.dev", // missing the `<location>-` prefix
		"us-central1.docker.pkg.dev", // dot instead of hyphen before docker
		"foo.bar-docker.pkg.dev", // dotted prefix is not a single location label
		"us-central1-docker.pkg.dev.evil.com", // trailing suffix (anchored regex)
		"us-central1-docker.pkg.deviant", // wrong TLD-like suffix
	];
	for (const domain of invalidGarDomains) {
		it(`rejects ${domain}`, ({ expect }) => {
			expect(() => getAndValidateRegistryType(domain)).toThrow(
				`${domain} is not a supported image registry`
			);
		});
	}

	it("does not treat ECR or DockerHub domains as GAR", ({ expect }) => {
		expect(
			getAndValidateRegistryType("123456789012.dkr.ecr.us-west-2.amazonaws.com")
				.type
		).toBe(ExternalRegistryKind.ECR);
		expect(getAndValidateRegistryType("docker.io").type).toBe(
			ExternalRegistryKind.DOCKER_HUB
		);
	});
});

describe("getAndValidateRegistryType - Cloudflare managed registry", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("recognizes the FedRAMP High managed registry from Wrangler config", ({
		expect,
	}) => {
		expect(
			getAndValidateRegistryType("registry.fed.cloudflare.com", {
				compliance_region: "fedramp_high",
			}).type
		).toBe("cloudflare");
	});

	it.for([
		"registry.cloudflare.com",
		"us.registry.cloudflare.com",
		"eu.registry.cloudflare.com",
		"frm.registry.cloudflare.com",
	])("recognizes %s in public production", (domain, { expect }) => {
		expect(getAndValidateRegistryType(domain).type).toBe("cloudflare");
	});

	it.for([
		"us.registry.cloudflare.com",
		"eu.registry.cloudflare.com",
		"frm.registry.cloudflare.com",
	])(
		"rejects jurisdictional registry %s in FedRAMP High and staging",
		(domain, { expect }) => {
			expect(() =>
				getAndValidateRegistryType(domain, {
					compliance_region: "fedramp_high",
				})
			).toThrow(`${domain} is not a supported image registry`);

			vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
			expect(() => getAndValidateRegistryType(domain)).toThrow(
				`${domain} is not a supported image registry`
			);
		}
	);
});

describe("validateAndEncodeGarKey", () => {
	it("base64-encodes a raw JSON key when the email matches", ({ expect }) => {
		expect(validateAndEncodeGarKey(serviceAccountKey, clientEmail)).toBe(
			Buffer.from(serviceAccountKey, "utf8").toString("base64")
		);
	});

	it("trims surrounding whitespace before encoding", ({ expect }) => {
		expect(
			validateAndEncodeGarKey(`\n  ${serviceAccountKey}  \n`, clientEmail)
		).toBe(Buffer.from(serviceAccountKey, "utf8").toString("base64"));
	});

	it("passes through an already base64-encoded key unchanged", ({ expect }) => {
		const base64Key = Buffer.from(serviceAccountKey, "utf8").toString("base64");
		expect(validateAndEncodeGarKey(base64Key, clientEmail)).toBe(base64Key);
	});

	it("accepts a key that is missing the optional private_key_id", ({
		expect,
	}) => {
		const keyWithoutPrivateKeyId = JSON.stringify({
			type: "service_account",
			project_id: "test-project",
			private_key: "fake-private-key",
			client_email: clientEmail,
			client_id: "123456789",
		});

		expect(validateAndEncodeGarKey(keyWithoutPrivateKeyId, clientEmail)).toBe(
			Buffer.from(keyWithoutPrivateKeyId, "utf8").toString("base64")
		);
	});

	it("accepts unused service-account key fields", ({ expect }) => {
		const keyWithUnusedFields = JSON.stringify({
			private_key: "fake-private-key",
			client_email: clientEmail,
			private_key_id: "test-key-id",
			token_uri: "https://oauth2.googleapis.com/token",
			universe_domain: "googleapis.com",
			unused_nested: { value: true },
		});

		expect(validateAndEncodeGarKey(keyWithUnusedFields, clientEmail)).toBe(
			Buffer.from(keyWithUnusedFields, "utf8").toString("base64")
		);
	});

	it("throws when --gar-email does not match the key's client_email", ({
		expect,
	}) => {
		expect(() =>
			validateAndEncodeGarKey(serviceAccountKey, "wrong@example.com")
		).toThrowErrorMatchingInlineSnapshot(
			`[Error: The provided --gar-email "wrong@example.com" does not match the service account email "wrangler-test@test-project.iam.gserviceaccount.com" in the key.]`
		);
	});

	it("rejects input that is neither JSON nor base64-encoded JSON", ({
		expect,
	}) => {
		expect(() =>
			validateAndEncodeGarKey("this is not a valid key", clientEmail)
		).toThrowErrorMatchingInlineSnapshot(
			"[Error: The Google service account key must be a JSON key file or its base64-encoded form.]"
		);
	});

	it("rejects a JSON value that is not an object", ({ expect }) => {
		expect(() =>
			validateAndEncodeGarKey("null", clientEmail)
		).toThrowErrorMatchingInlineSnapshot(
			"[Error: The Google service account key must be a JSON key file or its base64-encoded form.]"
		);
	});

	it("gives a targeted error when only a PEM private key is provided", ({
		expect,
	}) => {
		const pem =
			"-----BEGIN PRIVATE KEY-----\nMIIfakekeydata\n-----END PRIVATE KEY-----\n";
		expect(() =>
			validateAndEncodeGarKey(pem, clientEmail)
		).toThrowErrorMatchingInlineSnapshot(
			"[Error: The provided key appears to be a PEM private key. Provide the full Google service-account JSON key file, not just the private key.]"
		);
	});

	it("rejects a JSON string containing a base64-encoded key", ({ expect }) => {
		const base64Key = Buffer.from(serviceAccountKey, "utf8").toString("base64");
		expect(() =>
			validateAndEncodeGarKey(JSON.stringify(base64Key), clientEmail)
		).toThrowErrorMatchingInlineSnapshot(
			"[Error: The Google service account key must be a JSON key file or its base64-encoded form.]"
		);
	});

	it("rejects a key missing private_key", ({ expect }) => {
		expect(() =>
			validateAndEncodeGarKey(
				JSON.stringify({ client_email: clientEmail }),
				clientEmail
			)
		).toThrowErrorMatchingInlineSnapshot(
			"[Error: The Google service account key is missing required fields (private_key, client_email).]"
		);
	});

	it("rejects a key missing client_email", ({ expect }) => {
		expect(() =>
			validateAndEncodeGarKey(
				JSON.stringify({ private_key: "fake-private-key" }),
				clientEmail
			)
		).toThrowErrorMatchingInlineSnapshot(
			"[Error: The Google service account key is missing required fields (private_key, client_email).]"
		);
	});

	it("rejects a key with an empty private_key", ({ expect }) => {
		expect(() =>
			validateAndEncodeGarKey(
				JSON.stringify({ private_key: "", client_email: clientEmail }),
				clientEmail
			)
		).toThrowErrorMatchingInlineSnapshot(
			"[Error: The Google service account key has an empty private_key or client_email.]"
		);
	});

	it("rejects a key with an empty private_key_id", ({ expect }) => {
		expect(() =>
			validateAndEncodeGarKey(
				JSON.stringify({
					private_key: "fake-private-key",
					client_email: clientEmail,
					private_key_id: "",
				}),
				clientEmail
			)
		).toThrowErrorMatchingInlineSnapshot(
			"[Error: The Google service account key has an empty or invalid private_key_id.]"
		);
	});

	it("rejects a key with a non-string private_key_id", ({ expect }) => {
		expect(() =>
			validateAndEncodeGarKey(
				JSON.stringify({
					private_key: "fake-private-key",
					client_email: clientEmail,
					private_key_id: 42,
				}),
				clientEmail
			)
		).toThrowErrorMatchingInlineSnapshot(
			"[Error: The Google service account key has an empty or invalid private_key_id.]"
		);
	});
});

describe("prepareContainerImagesForDev", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it.skipIf(process.platform === "win32")(
		"prepares only the sidecar when no application images are configured",
		async ({ expect }) => {
			vi.mocked(runDockerCmd).mockClear();
			vi.stubEnv("MINIFLARE_CONTAINER_EGRESS_IMAGE", "proxy-everything:test");
			vi.stubEnv("MINIFLARE_CONTAINER_EGRESS_IMAGE_PLATFORM", undefined);
			const onStart = vi.fn();
			const onEnd = vi.fn();
			const result = await prepareContainerImagesForDev({
				dockerPath: "test-docker",
				containerOptions: [],
				dockerUnavailableHint: "test hint",
				registryConfigureCommand: "test registry configure",
				onContainerImagePreparationStart: onStart,
				onContainerImagePreparationEnd: onEnd,
				logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
			});
			expect(verifyDockerInstalled).toHaveBeenCalledWith(
				expect.objectContaining({
					dockerPath: "test-docker",
					hint: "test hint",
				})
			);
			expect(startContainerBuild).not.toHaveBeenCalled();
			expect(runDockerCmd).toHaveBeenCalledExactlyOnceWith("test-docker", [
				"pull",
				"proxy-everything:test",
			]);
			expect(onStart).not.toHaveBeenCalled();
			expect(onEnd).not.toHaveBeenCalled();
			expect(result).toEqual({ aborted: false });
		}
	);

	it.skipIf(process.platform === "win32")(
		"defaults the Docker error to running dev with no hint",
		async ({ expect }) => {
			vi.mocked(verifyDockerInstalled).mockClear();
			await prepareContainerImagesForDev({
				dockerPath: "test-docker",
				containerOptions: [],
				registryConfigureCommand: "test registry configure",
				onContainerImagePreparationStart: vi.fn(),
				onContainerImagePreparationEnd: vi.fn(),
				logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
			});
			expect(verifyDockerInstalled).toHaveBeenCalledWith(
				expect.objectContaining({
					operation: "running dev",
					hint: undefined,
				})
			);
		}
	);

	it.skipIf(process.platform === "win32")(
		"lets callers describe the operation and how to disable Containers",
		async ({ expect }) => {
			vi.mocked(verifyDockerInstalled).mockClear();
			await prepareContainerImagesForDev({
				dockerPath: "test-docker",
				containerOptions: [],
				registryConfigureCommand: "test registry configure",
				onContainerImagePreparationStart: vi.fn(),
				onContainerImagePreparationEnd: vi.fn(),
				logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
				operation: "running tests",
				dockerUnavailableHint: "Disable Containers in the test config.",
			});
			expect(verifyDockerInstalled).toHaveBeenCalledWith(
				expect.objectContaining({
					operation: "running tests",
					hint: "Disable Containers in the test config.",
				})
			);
		}
	);

	it("adds the caller's hint to the native Windows error", async ({
		expect,
		onTestFinished,
	}) => {
		const platform = vi
			.spyOn(process, "platform", "get")
			.mockReturnValue("win32");
		onTestFinished(() => platform.mockRestore());
		await expect(
			prepareContainerImagesForDev({
				dockerPath: "test-docker",
				containerOptions: [],
				registryConfigureCommand: "test registry configure",
				onContainerImagePreparationStart: vi.fn(),
				onContainerImagePreparationEnd: vi.fn(),
				logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
				dockerUnavailableHint: "Disable Containers in the test config.",
			})
		).rejects.toThrow(
			"Local development with containers is currently not supported on Windows. You should use WSL instead.\n\nDisable Containers in the test config."
		);
	});
});
