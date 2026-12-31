import { test } from "vitest";

test("runs in a browser", ({ expect }) => {
	document.body.innerHTML = "<h1>Hello</h1>";
	expect(document.querySelector("h1")?.textContent).toBe("Hello");
});
