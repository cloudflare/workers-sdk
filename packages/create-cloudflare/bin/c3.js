#!/usr/bin/env node

process.stderr.write(
	process.argv
		.slice(2)
		.some(
			(arg) =>
				arg === "--existing-script" || arg.startsWith("--existing-script=")
		)
		? "create-cloudflare no longer imports Workers. Please use `npx wrangler@latest init --from-dash <worker>` instead.\n"
		: "Create Cloudflare has been retired.\n" +
				"To create a standalone Worker, run `cf init my-worker`.\n" +
				"Get started: https://developers.cloudflare.com/cf/get-started/first-worker/\n" +
				"For framework-based apps, see https://developers.cloudflare.com/workers/framework-guides/\n"
);
process.exitCode = 1;
