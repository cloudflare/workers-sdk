interface Env {
	KV: {
		get(key: string): Promise<string | null>;
		put(key: string, value: string): Promise<void>;
	};
}

export default {
	async fetch(request: Request, env: Env) {
		if (request.method === "PUT") {
			await env.KV.put("key", await request.text());
			return new Response(null, { status: 204 });
		}
		return new Response(await env.KV.get("key"));
	},
};
