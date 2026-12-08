import { writeFile } from "node:fs/promises";
import { generateConfigJsonSchema } from "../dist/index.mjs";

await writeFile(
	new URL("../dist/config-schema.json", import.meta.url),
	JSON.stringify(generateConfigJsonSchema(), null, 2) + "\n"
);
