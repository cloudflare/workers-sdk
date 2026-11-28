import { quoteShellArgs } from "@cloudflare/cli-shared-helpers/command";
import { Framework } from "./framework-class";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";

export class Static extends Framework {
	configure({ outputDir, target }: ConfigurationOptions): ConfigurationResults {
		return {
			// cf writes the assets of a static site itself, without Wrangler
			buildTool: target === "cf" ? undefined : "wrangler",
			workerConfig: {},
			buildConfig: { assetsDirectory: outputDir },
			// cf doesn't save a static site's directory, so the deploy script names it
			...(target === "cf"
				? {
						packageJsonScriptsOverrides: {
							deploy: quoteShellArgs(["cf", "deploy", outputDir]),
						},
					}
				: {}),
		};
	}
}
