const assert = require("node:assert/strict");

const { IMPORT_ORDER, DESTINATION, MINIFLARE_OPTIONS } = process.env;

async function main() {
	if (IMPORT_ORDER === "Undici first") {
		require("undici");
	}
	const { Miniflare, fetch, Request } = require("../..");
	const {
		Agent,
		fetch: undiciFetch,
		getGlobalDispatcher,
		setGlobalDispatcher,
	} = require("undici");
	const transport = await import("@cloudflare/workers-utils/http-transport");
	const original = getGlobalDispatcher();
	const custom = new Agent({ allowH2: true, preferH2: true });
	const mf = new Miniflare(JSON.parse(MINIFLARE_OPTIONS));
	try {
		const dispatch = async (init) =>
			(await mf.dispatchFetch("http://placeholder/", init)).text();
		assert.equal(await dispatch(), "1.1");
		assert.equal(await (await fetch(DESTINATION)).text(), "1.1");
		assert.equal(getGlobalDispatcher(), original);
		assert.equal(await dispatch({ dispatcher: custom }), "2.0");
		assert.equal(
			await (
				await mf.dispatchFetch(
					new Request("http://placeholder/", { dispatcher: custom })
				)
			).text(),
			"2.0"
		);
		assert.equal(
			await (
				await fetch(new Request(DESTINATION, { dispatcher: custom }))
			).text(),
			"2.0"
		);
		setGlobalDispatcher(custom);
		assert.equal(await dispatch(), "1.1");
		assert.equal(await (await transport.fetch(DESTINATION)).text(), "1.1");
		assert.equal(
			await (await transport.request(DESTINATION)).body.text(),
			"1.1"
		);
		assert.equal(
			await (await transport.fetch(DESTINATION, { dispatcher: custom })).text(),
			"2.0"
		);
		assert.equal(
			await (
				await transport.request(DESTINATION, { dispatcher: custom })
			).body.text(),
			"2.0"
		);
		assert.equal(await (await undiciFetch(DESTINATION)).text(), "2.0");
		assert.equal(getGlobalDispatcher(), custom);
	} finally {
		await mf.dispose();
		await custom.close();
	}
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
