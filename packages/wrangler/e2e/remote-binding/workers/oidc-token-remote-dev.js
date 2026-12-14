export default {
	async fetch(request, env) {
		const token = await env.OIDC.getToken();
		const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
		const claims = JSON.parse(atob(payload));
		// The token is a bearer credential, so only its identity claims leave this Worker.
		return Response.json({
			iss: claims.iss,
			sub: claims.sub,
			aud: claims.aud,
			execution: claims.execution,
			version_id: claims.version_id ?? null,
		});
	},
};
