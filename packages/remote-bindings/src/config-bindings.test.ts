import { describe, test } from "vitest";
import { getRemoteBindings } from "./config-bindings";

describe("getRemoteBindings", () => {
	test("maps supported remote bindings", ({ expect }) => {
		expect(
			getRemoteBindings({
				env: {
					ANALYTICS: {
						type: "analytics-sql",
						dev: { remote: true },
					},
					K2: {
						type: "k2",
						id: "0123456789abcdef0123456789abcdef",
					},
					HYPERDRIVE: {
						type: "hyperdrive",
						id: "hyperdrive-id",
						dev: { remote: true },
					},
					RTK: {
						type: "realtime-kit",
						id: "2da1c5c6-8e8f-4119-b89e-18558e051486",
						dev: { remote: true },
					},
					OTLP: {
						type: "otlp",
						dev: { remote: true },
					},
				},
			})
		).toEqual({
			ANALYTICS: {
				type: "analytics",
				remote: true,
			},
			K2: {
				type: "k2",
				stream: "0123456789abcdef0123456789abcdef",
				remote: undefined,
			},
			HYPERDRIVE: {
				type: "hyperdrive",
				id: "hyperdrive-id",
				remote: true,
			},
			RTK: {
				type: "realtimekit",
				app_id: "2da1c5c6-8e8f-4119-b89e-18558e051486",
				remote: true,
			},
			OTLP: {
				type: "otlp",
				remote: true,
			},
		});
	});

	test("maps send-email bindings", ({ expect }) => {
		expect(
			getRemoteBindings({
				env: {
					DESTINATION: {
						type: "send-email",
						destinationAddress: "destination@example.com",
						allowedSenderAddresses: ["sender@example.com"],
						dev: { remote: true },
					},
					ALLOWED_DESTINATIONS: {
						type: "send-email",
						allowedDestinationAddresses: [
							"first@example.com",
							"second@example.com",
						],
					},
					UNRESTRICTED: { type: "send-email" },
				},
			})
		).toEqual({
			DESTINATION: {
				type: "send_email",
				destination_address: "destination@example.com",
				allowed_sender_addresses: ["sender@example.com"],
				remote: true,
			},
			ALLOWED_DESTINATIONS: {
				type: "send_email",
				allowed_destination_addresses: [
					"first@example.com",
					"second@example.com",
				],
				allowed_sender_addresses: undefined,
				remote: undefined,
			},
			UNRESTRICTED: {
				type: "send_email",
				allowed_sender_addresses: undefined,
				remote: undefined,
			},
		});
	});
});
