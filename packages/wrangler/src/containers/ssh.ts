import {
	containersSshOptions,
	initContainersSharedContext,
	shouldUseStdio,
	sshCommand,
} from "@cloudflare/containers-shared";
import { fetchResult } from "../cfetch";
import { fillOpenAPIConfiguration } from "../cloudchamber/common";
import { createCommand } from "../core/create-command";
import { logger } from "../logger";
import { containersScope } from "./index";

export { verifySshInstalled } from "@cloudflare/containers-shared";

export const containersSshCommand = createCommand({
	metadata: {
		description: "SSH into a container",
		status: "stable",
		owner: "Product: Cloudchamber",
	},
	behaviour: {
		supportTemporary: true,
		printBanner: (args) =>
			!shouldUseStdio({ ...args, command: args._.slice(2).map(String) }) &&
			process.stdout.isTTY === true,
	},
	args: {
		ID: {
			describe: "ID of the container instance",
			type: "string",
			demandOption: true,
		},
		...containersSshOptions,
	},
	positionalArgs: ["ID"],
	async handler(args, { config }) {
		await fillOpenAPIConfiguration(config, containersScope);
		initContainersSharedContext({
			logger,
			fetchResult,
		});
		const exitCode = await sshCommand(
			{
				...args,
				id: args.ID,
				command: args._.slice(2).map(String),
			},
			"wrangler"
		);
		if (exitCode !== undefined) {
			process.exitCode = exitCode;
		}
	},
});
