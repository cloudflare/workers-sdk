import {
	getGlobalDispatcher,
	MockAgent,
	Request,
	setGlobalDispatcher,
} from "undici";
import { test } from "vitest";
import { fetch } from "../src/http-transport";

test("preserves RequestInit getters and uses the current global mock dispatcher", async ({
	expect,
	onTestFinished,
}) => {
	const original = getGlobalDispatcher();
	const mock = new MockAgent();
	mock.disableNetConnect();
	setGlobalDispatcher(mock);
	onTestFinished(async () => {
		setGlobalDispatcher(original);
		await mock.close();
	});
	mock
		.get("https://example.test")
		.intercept({ path: "/", method: "POST", body: "example payload" })
		.reply(200, "mocked");
	const init = new (class {
		get method() {
			return "POST";
		}
		get body() {
			return "example payload";
		}
	})();
	const response = await fetch("https://example.test/", init);
	expect(await response.text()).toBe("mocked");
	expect(getGlobalDispatcher()).toBe(mock);
});

test("uses the dispatcher on a cloned Request unless init overrides it", async ({
	expect,
	onTestFinished,
}) => {
	const url = "https://example.test/";
	const requestDispatcher = new MockAgent();
	const initDispatcher = new MockAgent();
	for (const [dispatcher, response] of [
		[requestDispatcher, "request"],
		[initDispatcher, "init"],
	] as const) {
		dispatcher.disableNetConnect();
		dispatcher
			.get(new URL(url).origin)
			.intercept({ path: "/" })
			.reply(200, response);
		onTestFinished(() => dispatcher.close());
	}
	const input = new Request(url, { dispatcher: requestDispatcher }).clone();
	expect(await (await fetch(input)).text()).toBe("request");
	expect(
		await (await fetch(input, { dispatcher: initDispatcher })).text()
	).toBe("init");
});
