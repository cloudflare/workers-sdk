import { test } from "vitest";
import {
	getJsonResponse,
	getTextResponse,
	isBuild,
} from "../../__test-utils__";

test.runIf(!isBuild)(
	"can import module from child environment",
	async ({ expect }) => {
		const response = await getTextResponse();
		expect(response).toBe("Hello from the child environment");
	}
);

test.runIf(!isBuild).for(["parent", "child"])(
	"resolves dependency directory imports in the %s environment",
	async (environment, { expect }) => {
		expect(await getJsonResponse(`/${environment}-dependencies`)).toEqual({
			mainEntry: "main",
			moduleEntry: "module",
		});
	}
);
