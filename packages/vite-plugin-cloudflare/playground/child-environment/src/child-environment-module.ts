// @ts-expect-error - no types
import { getEnvironmentName } from "virtual:environment-name";

export { getDependencyEntries } from "./dependency-entries";

export function getMessage() {
	return `Hello from the ${getEnvironmentName()} environment`;
}
