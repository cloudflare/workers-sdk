import { AutoConfigFrameworkConfigurationError } from "../errors";
import { Framework } from "./framework-class";

/** A framework that autoconfig doesn't list. cf can't tell what such a project deploys. */
export class UnknownFramework extends Framework {
	configure(): never {
		throw new AutoConfigFrameworkConfigurationError(
			`cf can't set up ${this.name} projects automatically yet. To deploy files you've already built, run \`cf deploy <directory>\`.`,
			{ telemetryMessage: "autoconfig framework unknown for cf" }
		);
	}
}
