import { test } from "vitest";
import { getJsonResponse } from "../../__test-utils__";

test("resolves the package.json import to the Worker's generated module", async ({
	expect,
}) => {
	expect(await getJsonResponse()).toEqual({ greeting: "Hello from Worker A" });
});
