const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");

const {
	DESTINATION: destination,
	PROXY_URL: proxyURL,
	MINIFLARE_OPTIONS,
} = process.env;
const { mode, custom, undiciFirst, replaceHttpAgent, clearProxyEnv } =
	JSON.parse(process.env.PROXY_TEST_CASE);
const options = JSON.parse(MINIFLARE_OPTIONS);

async function main() {
	const nativeFetch = async () => (await globalThis.fetch(destination)).text();
	const loadUndici = () => require("undici");
	const legacyOnly = !Object.hasOwn(
		globalThis,
		Symbol.for("undici.globalDispatcher.2")
	);
	assert.equal(await nativeFetch(), mode === "off" ? "direct" : "proxied");
	if (replaceHttpAgent) {
		const http = require("node:http");
		http.globalAgent = new http.Agent();
	}
	const clearedLegacyProxyEnv = legacyOnly && clearProxyEnv;
	if (clearedLegacyProxyEnv) {
		process.env.HTTP_PROXY = "";
		process.env.http_proxy = "";
		process.env.HTTPS_PROXY = "";
		process.env.https_proxy = "";
	}
	const undiciBefore = undiciFirst ? loadUndici() : undefined;
	let customAgent;
	if (custom === "before") {
		customAgent = new undiciBefore.Agent();
		undiciBefore.setGlobalDispatcher(customAgent);
	}
	const beforeImport = undiciBefore?.getGlobalDispatcher();
	const nativeBeforeImport = await nativeFetch();
	const { Miniflare } = require("../..");
	const {
		Agent,
		EnvHttpProxyAgent,
		MockAgent,
		fetch,
		getGlobalDispatcher,
		setGlobalDispatcher,
	} = loadUndici();
	if (undiciBefore) assert.equal(getGlobalDispatcher(), beforeImport);
	assert.equal(await nativeFetch(), nativeBeforeImport);
	assert.equal(
		nativeBeforeImport,
		mode === "off" || custom === "before" || (undiciFirst && legacyOnly)
			? "direct"
			: "proxied"
	);
	if (custom === "after") {
		customAgent = new Agent();
		setGlobalDispatcher(customAgent);
	}
	const dispatcher = getGlobalDispatcher();
	const proxyAgent = new EnvHttpProxyAgent({ httpProxy: proxyURL });
	const metadata = { colo: "TST" };
	const metadataMock = new MockAgent();
	if (options.cf) {
		metadataMock.disableNetConnect();
		metadataMock
			.get("https://workers.cloudflare.com")
			.intercept({ path: "/cf.json" })
			.reply(200, metadata);
		const proxyDispatcher = legacyOnly
			? EnvHttpProxyAgent.prototype
			: dispatcher;
		const proxyDispatch = proxyDispatcher.dispatch;
		proxyDispatcher.dispatch = function (init, handler) {
			if (
				String(init.origin) === "https://workers.cloudflare.com" &&
				init.path === "/cf.json"
			) {
				return metadataMock.dispatch(init, handler);
			}
			return proxyDispatch.call(this, init, handler);
		};
	}
	const mf = new Miniflare(options);
	try {
		const fetchGlobally = async () => (await fetch(destination)).text();
		const dispatch = async (init) =>
			(await mf.dispatchFetch("http://placeholder/", init)).text();
		const beforeDispatch = await fetchGlobally();
		const expected =
			mode === "off" ||
			customAgent ||
			(undiciFirst && legacyOnly) ||
			clearedLegacyProxyEnv
				? "direct"
				: "proxied";
		assert.equal(await dispatch(), expected);
		if (options.cf) {
			metadataMock.assertNoPendingInterceptors();
			assert.deepEqual(
				JSON.parse(await readFile(options.cf, "utf8")),
				metadata
			);
		}
		assert.equal(await dispatch({ dispatcher: proxyAgent }), "proxied");
		assert.equal(getGlobalDispatcher(), dispatcher);
		assert.equal(await fetchGlobally(), beforeDispatch);
		process.env.no_proxy = "*";
		assert.equal(await dispatch(), "direct");
		process.env.no_proxy = "";
		assert.equal(await dispatch(), expected);
	} finally {
		await mf.dispose();
		await proxyAgent.close();
		await metadataMock.close();
		await customAgent?.close();
	}
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
