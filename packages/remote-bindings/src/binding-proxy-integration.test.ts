import { Miniflare } from "miniflare";
import { test } from "vitest";
import remoteBindingsWorkerSource from "worker:remoteBindings/ProxyServerWorker";
import type { RemoteProxyConnectionString } from "miniflare";

// Exercise the retained proxy with the released runtime's real email RPC encoder.
test.for(["string", "stream"])(
	"forwards a native EmailMessage from a %s through the retained proxy",
	async (format, { expect, onTestFinished }) => {
		const proxy = new Miniflare({
			workers: [
				{
					config: {
						name: "email-proxy",
						compatibilityDate: "2026-11-27",
						manifest: {
							mainModule: "index.mjs",
							modules: {
								"proxy.mjs": {
									type: "esm",
									contents: remoteBindingsWorkerSource,
								},
								"index.mjs": {
									type: "esm",
									contents: `
import proxy from "./proxy.mjs";
const messages = [];
class SendEmail {
  async send(message) {
    if (!(message.raw instanceof ReadableStream)) throw new Error("Expected raw byte stream");
    messages.push({ from: message.from, to: message.to, raw: await new Response(message.raw).text() });
  }
}
const binding = new SendEmail();
export default {
  fetch(request, env, ctx) {
    if (new URL(request.url).pathname === "/messages") return Response.json(messages);
    return proxy.fetch(request, { EMAIL: binding }, ctx);
  }
};`,
								},
							},
						},
					},
				},
			],
		});
		onTestFinished(() => proxy.dispose());
		const proxyUrl = await proxy.ready;
		const client = new Miniflare({
			workers: [
				{
					config: {
						name: "email-client",
						compatibilityDate: "2026-11-27",
						manifest: {
							mainModule: "index.mjs",
							modules: {
								"index.mjs": {
									type: "esm",
									contents: `
import { EmailMessage } from "cloudflare:email";
export default {
  async fetch(request, env) {
    const raw = ${JSON.stringify(format)} === "string" ? await request.text() : request.body;
    await env.EMAIL.send(new EmailMessage("sender@example.com", "recipient@example.com", raw));
    return new Response("sent");
  }
};`,
								},
							},
						},
						env: { EMAIL: { type: "send-email", dev: { remote: true } } },
					},
					dev: {
						remoteProxyConnectionString:
							proxyUrl as RemoteProxyConnectionString,
					},
				},
			],
		});
		onTestFinished(() => client.dispose());
		const raw = "Subject: Café\r\n\r\nHello!";
		const response = await client.dispatchFetch("http://localhost/", {
			method: "POST",
			body: raw,
		});
		expect(await response.text()).toBe("sent");
		const messages = await proxy.dispatchFetch(new URL("/messages", proxyUrl));
		expect(await messages.json()).toEqual([
			{ from: "sender@example.com", to: "recipient@example.com", raw },
		]);
	}
);

test("forwards RealtimeKit meeting capabilities through the retained proxy", async ({
	expect,
	onTestFinished,
}) => {
	const proxy = new Miniflare({
		workers: [
			{
				config: {
					name: "realtimekit-proxy",
					compatibilityDate: "2026-11-27",
					manifest: {
						mainModule: "index.mjs",
						modules: {
							"proxy.mjs": {
								type: "esm",
								contents: remoteBindingsWorkerSource,
							},
							"index.mjs": {
								type: "esm",
								contents: `
import proxy from "./proxy.mjs";
const binding = {
  createMeeting(input) {
    return {
      id: "meeting-1",
      title: input.title,
      addParticipant(participant) { return { id: "participant-1", ...participant }; }
    };
  }
};
export default { fetch(request, env, ctx) { return proxy.fetch(request, { RTK: binding }, ctx); } };`,
							},
						},
					},
				},
			},
		],
	});
	onTestFinished(() => proxy.dispose());
	const proxyUrl = await proxy.ready;
	const client = new Miniflare({
		workers: [
			{
				config: {
					name: "realtimekit-client",
					compatibilityDate: "2026-11-27",
					manifest: {
						mainModule: "index.mjs",
						modules: {
							"index.mjs": {
								type: "esm",
								contents: `
export default {
  async fetch(request, env) {
    const meeting = await env.RTK.createMeeting({ title: "Standup" });
    const participant = await meeting.addParticipant({ custom_participant_id: "user-1", name: "User 1" });
    return Response.json({ id: meeting.id, title: meeting.title, participant });
  }
};`,
							},
						},
					},
					env: {
						RTK: {
							type: "realtime-kit",
							id: "2da1c5c6-8e8f-4119-b89e-18558e051486",
							dev: { remote: true },
						},
					},
				},
				dev: {
					remoteProxyConnectionString: proxyUrl as RemoteProxyConnectionString,
				},
			},
		],
	});
	onTestFinished(() => client.dispose());
	const response = await client.dispatchFetch("http://localhost/");
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({
		id: "meeting-1",
		title: "Standup",
		participant: {
			id: "participant-1",
			custom_participant_id: "user-1",
			name: "User 1",
		},
	});
});
