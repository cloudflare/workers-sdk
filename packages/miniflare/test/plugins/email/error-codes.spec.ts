import { Miniflare } from "miniflare";
import dedent from "ts-dedent";
import { test } from "vitest";
import { singleModuleManifest, useDispose } from "../../test-shared";

// https://github.com/cloudflare/workers-sdk/issues/17363
// The Email Sending Workers API documents a machine-readable `code` on each
// error `send()` rejects with. The local simulator must expose the same codes
// so Worker code that branches on them behaves the same locally.

const ERROR_CODE_WORKER = dedent /* javascript */ `
	import { EmailMessage } from "cloudflare:email";

	export default {
		async fetch(request, env) {
			const from = "sender@example.com";
			const to = "recipient@example.com";
			const structured = { from, to, subject: "Fixed destination", text: "Fixture" };
			const raw = "From: " + from + "\\r\\nTo: " + to + "\\r\\nSubject: No message ID\\r\\nDate: Thu, 26 Nov 2026 00:00:00 +0000\\r\\n\\r\\nFixture\\r\\n";
			const scenarios = {
				"/control": () => env.EMAIL.send(structured),
				"/wrong-destination": () => env.EMAIL.send({ ...structured, to: "other@example.com" }),
				"/wrong-destination-raw": () => env.EMAIL.send(new EmailMessage(from, "other@example.com", raw)),
				"/wrong-sender": () => env.SENDER.send(structured),
				"/wrong-sender-raw": () => env.SENDER.send(new EmailMessage(from, to, raw)),
				"/missing-message-id": () => env.EMAIL.send(new EmailMessage(from, to, raw)),
			};
			try {
				await scenarios[new URL(request.url).pathname]();
				return Response.json({ accepted: true });
			} catch (error) {
				return Response.json({
					accepted: false,
					name: error.name,
					message: error.message,
					code: error.code ?? null,
				});
			}
		},
	};
`;

function useErrorCodeMiniflare() {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-03-17",
					manifest: singleModuleManifest(ERROR_CODE_WORKER),
					env: {
						EMAIL: {
							type: "send-email",
							destinationAddress: "recipient@example.com",
						},
						SENDER: {
							type: "send-email",
							allowedSenderAddresses: ["other@example.com"],
						},
					},
				},
			},
		],
	});
	useDispose(mf);
	return mf;
}

async function send(mf: Miniflare, path: string) {
	const res = await mf.dispatchFetch(`http://localhost${path}`);
	return (await res.json()) as {
		accepted: boolean;
		name?: string;
		message?: string;
		code?: string | null;
	};
}

test("send_email control send succeeds", async ({ expect }) => {
	const mf = useErrorCodeMiniflare();
	expect(await send(mf, "/control")).toEqual({ accepted: true });
});

test("send_email rejects a disallowed recipient with E_RECIPIENT_NOT_ALLOWED", async ({
	expect,
}) => {
	const mf = useErrorCodeMiniflare();
	const structured = await send(mf, "/wrong-destination");
	expect(structured.accepted).toBe(false);
	expect(structured.message).toContain("not allowed");
	expect(structured.code).toBe("E_RECIPIENT_NOT_ALLOWED");

	const raw = await send(mf, "/wrong-destination-raw");
	expect(raw.accepted).toBe(false);
	expect(raw.message).toContain("not allowed");
	expect(raw.code).toBe("E_RECIPIENT_NOT_ALLOWED");
});

test("send_email rejects a disallowed sender with E_SENDER_NOT_VERIFIED", async ({
	expect,
}) => {
	const mf = useErrorCodeMiniflare();
	const structured = await send(mf, "/wrong-sender");
	expect(structured.accepted).toBe(false);
	expect(structured.message).toContain("not allowed");
	expect(structured.code).toBe("E_SENDER_NOT_VERIFIED");

	const raw = await send(mf, "/wrong-sender-raw");
	expect(raw.accepted).toBe(false);
	expect(raw.message).toContain("not allowed");
	expect(raw.code).toBe("E_SENDER_NOT_VERIFIED");
});

test("send_email rejects a raw message without Message-ID with E_FIELD_MISSING", async ({
	expect,
}) => {
	const mf = useErrorCodeMiniflare();
	const result = await send(mf, "/missing-message-id");
	expect(result.accepted).toBe(false);
	expect(result.message).toContain("message-id");
	expect(result.code).toBe("E_FIELD_MISSING");
});
