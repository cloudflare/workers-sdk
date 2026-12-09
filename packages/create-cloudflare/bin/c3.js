#!/usr/bin/env node

process.stderr.write(
	"create-cloudflare no longer scaffolds projects. Please use `vp create` instead.\n"
);
process.exitCode = 1;
