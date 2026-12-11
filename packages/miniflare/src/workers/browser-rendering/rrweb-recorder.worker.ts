import { getRecordConsolePlugin } from "@rrweb/rrweb-plugin-console-record";
import { record } from "rrweb";

interface RecordedWindow {
	top: unknown;
	sendEvents?: (event: string) => void;
}

const page = globalThis as unknown as RecordedWindow;

const sendEvents = page.sendEvents;
Reflect.deleteProperty(page, "sendEvents");

if (page.top === page && sendEvents !== undefined) {
	try {
		record({
			recordAfter: "DOMContentLoaded",
			emit: (event) => sendEvents(JSON.stringify(event)),
			recordCanvas: true,
			inlineStylesheet: true,
			collectFonts: true,
			maskAllInputs: true,
			plugins: [
				getRecordConsolePlugin({
					level: [
						"assert",
						"count",
						"debug",
						"dir",
						"dirxml",
						"error",
						"group",
						"groupCollapsed",
						"info",
						"log",
						"table",
						"time",
						"timeEnd",
						"timeLog",
						"trace",
						"warn",
					],
					lengthThreshold: 2000,
					stringifyOptions: {
						stringLengthLimit: 1000,
						numOfKeysLimit: 50,
						depthOfLimit: 4,
					},
				}),
			],
		});
	} catch {}
}
