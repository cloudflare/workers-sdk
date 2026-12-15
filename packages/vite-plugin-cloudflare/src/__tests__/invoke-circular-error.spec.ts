import * as fs from "node:fs";
import * as path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import { createServer } from "vite";
import { onTestFinished, test } from "vitest";

const FIXTURES_ROOT = path.resolve(
	__dirname,
	"fixtures",
	"invoke-circular-error"
);

function createRoot() {
	fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
	const root = fs.realpathSync(
		fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-"))
	);
	onTestFinished(() => removeDirSync(root));
	return root;
}

/**
 * Starts a dev server for a Worker that imports `src/word.ts`, with a plugin
 * that throws the error `createError` returns while transforming that module,
 * and returns what starting the server threw.
 */
async function startServerWithFailingTransform(
	createError: () => Error
): Promise<unknown> {
	const root = createRoot();

	fs.mkdirSync(path.join(root, "src"), { recursive: true });
	fs.writeFileSync(
		path.join(root, "src/index.ts"),
		"import { word } from './word';\nexport default { fetch: () => new Response(word) };\n"
	);
	fs.writeFileSync(
		path.join(root, "src/word.ts"),
		"export const word = 'ok';\n"
	);

	const failingTransform = {
		name: "failing-transform",
		transform(_code: string, id: string) {
			if (!id.endsWith("/word.ts")) {
				return undefined;
			}
			throw createError();
		},
	};

	try {
		const server = await createServer({
			root,
			configFile: false,
			logLevel: "silent",
			plugins: [
				cloudflare({
					// The dev server fails to start, so nothing disposes of its Miniflare
					// instance. Keep its state out of `root` so that Windows can remove it.
					persistState: false,
					config: (loadedConfig) => ({
						...loadedConfig,
						worker: {
							...loadedConfig.worker,
							name: "invoke-error",
							entrypoint: "./src/index.ts",
						},
					}),
				}),
				failingTransform,
			],
		});
		await server.close();
	} catch (thrown) {
		return thrown;
	}
	return undefined;
}

/**
 * Regression tests for #16339: an error thrown by a Vite plugin while
 * transforming a module imported by the Worker must reach the Worker as the
 * original error, even if the error carries a field that cannot be serialized.
 *
 * Before the fix, the `__VITE_INVOKE_MODULE__` fetcher handler in
 * `miniflare-options.ts` serialized the module runner invoke result with
 * `MiniflareResponse.json()`. When a transform error had a circular field,
 * `JSON.stringify` threw inside the handler, workerd turned that into a 500
 * response whose body was the `TypeError` text, and the module runner's
 * `await response.json()` then threw `SyntaxError: Unexpected token 'T',
 * "TypeError:"... is not valid JSON` instead of the original error.
 */
test.for([
	{
		description: "(circular: false)",
		createError: () => new Error("word.ts could not be transformed"),
	},
	{
		description: "(circular: true)",
		createError: () => {
			const error = new Error("word.ts could not be transformed");
			(error as unknown as { self: unknown }).self = error;
			return error;
		},
	},
	{
		description: "whose toJSON method throws",
		createError: () => {
			const error = new Error("word.ts could not be transformed");
			// An own `toJSON` method is copied onto the invoke result with the
			// error's other properties, and is called whenever it is serialized.
			(error as unknown as { toJSON: () => never }).toJSON = () => {
				throw new Error("toJSON failed");
			};
			return error;
		},
	},
])(
	"a transform error $description surfaces as the original error",
	async ({ createError }, { expect }) => {
		const error = await startServerWithFailingTransform(createError);

		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toBe("word.ts could not be transformed");
		// The original error must not be replaced by the JSON `SyntaxError`
		// caused by serializing it.
		expect((error as Error).message).not.toContain("is not valid JSON");
	}
);
