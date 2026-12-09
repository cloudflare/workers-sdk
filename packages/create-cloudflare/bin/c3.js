#!/usr/bin/env node

process.stderr.write(
	process.argv
		.slice(2)
		.some(
			(arg) =>
				arg === "--existing-script" || arg.startsWith("--existing-script=")
		)
		? "create-cloudflare no longer imports Workers. Please use `npx wrangler@latest init --from-dash <worker>` instead.\n"
		: "create-cloudflare no longer scaffolds projects. Please use `vp create` instead.\n"
);
process.exitCode = 1;
