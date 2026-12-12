import { Framework } from "./framework-class";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";

export class NoOpFramework extends Framework {
	async configure({
		workerConfig,
	}: ConfigurationOptions): Promise<ConfigurationResults> {
		return { workerConfig };
	}
}
