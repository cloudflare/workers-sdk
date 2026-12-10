import fs from "node:fs";
import path from "node:path";
import { UserError } from "@cloudflare/workers-utils";
import { FormData } from "undici";
import { fetchResult } from "../cfetch";
import { createCommand } from "../core/create-command";
import { logger } from "../logger";
import { requireAuth } from "../user";
import { getErrorMessage } from "./utils";
import type { Finetune } from "./types";
import type { Message } from "@cloudflare/workers-utils";

const requiredAssets = ["adapter_config.json", "adapter_model.safetensors"];

export const aiFineTuneCreateCommand = createCommand({
	metadata: {
		description: "Create finetune and upload assets",
		status: "stable",
		owner: "Product: AI",
	},
	args: {
		model_name: {
			type: "string",
			demandOption: true,
			description: "The catalog model name",
		},
		finetune_name: {
			type: "string",
			demandOption: true,
			description: "The finetune name",
		},
		folder_path: {
			type: "string",
			demandOption: true,
			description: "The folder path containing the finetune assets",
		},
	},
	positionalArgs: ["model_name", "finetune_name", "folder_path"],
	async handler({ finetune_name, model_name, folder_path }, { config }) {
		const accountId = await requireAuth(config);

		logger.log(
			`🌀 Creating new finetune "${finetune_name}" for model "${model_name}"...`
		);

		let files: fs.Dirent[];
		try {
			files = fs.readdirSync(folder_path, {
				withFileTypes: true,
			});
		} catch (e) {
			throw new UserError(
				`🚨 Folder does not exist: ${getErrorMessage(e as Message)}`,
				{ cause: e, telemetryMessage: "ai finetune create folder not found" }
			);
		}

		if (
			!requiredAssets.every((asset) =>
				files.some((file) => file.name === asset)
			)
		) {
			throw new UserError(
				`🚨 Asset missing. Required assets: ${requiredAssets.join(", ")}`,
				{ telemetryMessage: "ai finetune create assets missing" }
			);
		}

		let finetune: Finetune;
		try {
			finetune = await fetchResult<Finetune>(
				config,
				`/accounts/${accountId}/ai/finetunes`,
				{
					method: "POST",
					body: JSON.stringify({
						model: model_name,
						name: finetune_name,
						description: "",
					}),
				}
			);
		} catch (e) {
			throw new UserError(
				`🚨 Finetune couldn't be created: ${getErrorMessage(e as Message)}`,
				{ cause: e, telemetryMessage: "ai finetune create request failed" }
			);
		}

		for (const file of files) {
			if (requiredAssets.includes(file.name)) {
				const filePath = path.join(folder_path, file.name);
				logger.log(`🌀 Uploading file "${filePath}" to "${finetune_name}"...`);
				try {
					const formdata = new FormData();
					formdata.set("file_name", file.name);
					formdata.set("file", new Blob([fs.readFileSync(filePath)]));
					await fetchResult<void>(
						config,
						`/accounts/${accountId}/ai/finetunes/${finetune.id}/finetune-assets`,
						{
							method: "POST",
							body: formdata,
						}
					);
				} catch (e) {
					throw new UserError(
						`🚨 Couldn't upload file "${filePath}": ${getErrorMessage(
							e as Message
						)}\n` +
							`The finetune "${finetune_name}" (id: ${finetune.id}) was created but is missing its assets.`,
						{ cause: e, telemetryMessage: "ai finetune create upload failed" }
					);
				}
			}
		}
		logger.log(
			`✅ Assets uploaded, finetune "${finetune_name}" is ready to use.`
		);
	},
});
