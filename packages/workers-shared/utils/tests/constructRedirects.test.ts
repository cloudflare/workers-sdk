import { test } from "vitest";
import { constructRedirects } from "../configuration/constructConfiguration";
import { parseRedirects } from "../configuration/parseRedirects";
import type { Logger } from "../configuration/types";

const logger: Logger = {
	debug: () => {},
	log: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

test("constructRedirects keeps file order for Pages and sorts dynamic rules by UTF-8 bytes for Workers Static Assets", ({
	expect,
}) => {
	const redirects =
		parseRedirects(`/managers/:manager.html /cli/managers/:manager/ 301
/managers/* /cli/managers/:splat 301
`);

	const pages = constructRedirects({
		redirects,
		logger,
		mode: "pages",
	}).redirects;
	const workers = constructRedirects({
		redirects,
		logger,
		mode: "workers-static-assets",
	}).redirects;

	expect(Object.keys(pages?.rules ?? {})).toEqual([
		"/managers/:manager.html",
		"/managers/*",
	]);
	expect(Object.keys(workers?.rules ?? {})).toEqual([
		"/managers/*",
		"/managers/:manager.html",
	]);
});

test("constructRedirects sorts dynamic rules by UTF-8 byte order (uppercase before lowercase, symbols before letters)", ({
	expect,
}) => {
	const redirects = parseRedirects(`/z/* /lower/:splat 301
/Z/* /upper/:splat 301
/a/:id /param/:id 301
/* /fallback/:splat 301
`);

	const workers = constructRedirects({
		redirects,
		logger,
		mode: "workers-static-assets",
	}).redirects;

	expect(Object.keys(workers?.rules ?? {})).toEqual([
		"/*",
		"/Z/*",
		"/a/:id",
		"/z/*",
	]);
});

test("constructRedirects preserves staticRules lineNumber metadata in Workers Static Assets mode", ({
	expect,
}) => {
	const redirects = parseRedirects(`/z /target-z 301
/a /target-a 302
/wild/* /target-wild/:splat 301
`);

	const workers = constructRedirects({
		redirects,
		logger,
		mode: "workers-static-assets",
	}).redirects;

	expect(workers?.staticRules).toEqual({
		"/z": { status: 301, to: "/target-z", lineNumber: 1 },
		"/a": { status: 302, to: "/target-a", lineNumber: 2 },
	});
	expect(Object.keys(workers?.rules ?? {})).toEqual(["/wild/*"]);
});
