export default {
	async fetch(request, env) {
		return env.CREDENTIAL_WORKER.fetch("http://example.com");
	},
};
