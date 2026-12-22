export default {
	async fetch(request, env) {
		// An empty export exercises ingestion without adding trace records to the account.
		const response = await env.OTLP.ingest(
			{ resourceSpans: [] },
			{ contentType: "application/json" }
		);
		return new Response(`OTLP ingest status: ${response.status}`);
	},
};
