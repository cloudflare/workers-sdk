/**
 * Narrows an `Accept-Encoding` value to the content codings `fetch()` decodes
 * in the user Worker: `gzip`, and `br` with `brotli_content_encoding`. A body
 * in any other coding, such as `zstd`, reaches the Worker still encoded, so
 * reading it yields the compressed bytes:
 * https://github.com/cloudflare/workers-sdk/issues/9522
 *
 * `identity` and refusals (`q=0`) are kept, and `*` stands for the decodable
 * codings the value doesn't list. When no decodable coding is left, the Worker
 * asked for compression it can't decode, so it gets the ones it can.
 *
 * @param value The `Accept-Encoding` the Worker sent
 * @param brotli Whether the Worker's `fetch()` decodes `br`
 * @returns The value to send, or `value` itself when it needs no change
 */
export function decodableEncodings(value: string, brotli: boolean): string {
	const decodable = brotli ? ["br", "gzip"] : ["gzip"];
	const items = value
		.split(",")
		.map((item) => item.trim())
		.filter((item) => item !== "")
		.map((item) => {
			const separator = item.indexOf(";");
			const coding = (separator === -1 ? item : item.slice(0, separator))
				.trim()
				.toLowerCase();
			const params = separator === -1 ? "" : item.slice(separator);
			return { coding, params, refused: isRefusal(params) };
		});
	const listed = new Set(items.map(({ coding }) => coding));
	const kept: { coding: string; params: string; refused: boolean }[] = [];
	for (const item of items) {
		if (item.coding === "*") {
			for (const coding of decodable) {
				if (!listed.has(coding)) {
					kept.push({ ...item, coding });
				}
			}
		} else if (
			item.coding === "identity" ||
			decodable.includes(item.coding) ||
			// A refusal can't make the origin send a coding we can't decode
			item.refused
		) {
			kept.push(item);
		}
	}
	if (
		kept.length === items.length &&
		kept.every((item, index) => item === items[index])
	) {
		return value;
	}
	if (!kept.some((item) => !item.refused && decodable.includes(item.coding))) {
		const refused = new Set(
			kept.filter((item) => item.refused).map(({ coding }) => coding)
		);
		kept.unshift(
			...decodable
				.filter((coding) => !refused.has(coding))
				.map((coding) => ({ coding, params: "", refused: false }))
		);
	}
	return kept.map(({ coding, params }) => coding + params).join(", ");
}

function isRefusal(params: string): boolean {
	return /;\s*q\s*=\s*0(\.0{0,3})?\s*(;|$)/i.test(params);
}
