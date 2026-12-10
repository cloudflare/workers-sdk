import { UserError } from "@cloudflare/workers-utils";

/**
 * Remove trailing white space from inputs.
 * Matching Wrangler legacy behavior with handling inputs
 */
export function trimTrailingWhitespace(str: string) {
	return str.trimEnd();
}

/**
 * Read a secret value piped into stdin.
 *
 * Trailing whitespace is removed, as for an interactively entered value.
 * Nothing piped in (for example when stdin is closed) would otherwise upload an
 * empty secret and report success, so it is reported as an error instead.
 */
export async function readSecretFromStdin(): Promise<string> {
	const secretValue = trimTrailingWhitespace(await readFromStdin());
	if (!secretValue) {
		throw new UserError(
			"No secret value was provided on stdin. Pipe the secret value into this command, or run it in an interactive terminal to be prompted for it.",
			{ telemetryMessage: "secret stdin missing value" }
		);
	}
	return secretValue;
}

/**
 * Get a promise to the streamed input from stdin.
 *
 * This function can be used to grab the incoming stream of data from, say,
 * piping the output of another process into the wrangler process.
 */
export function readFromStdin(): Promise<string> {
	return new Promise((resolve, reject) => {
		const stdin = process.stdin;
		const chunks: string[] = [];

		// When there is data ready to be read, the `readable` event will be triggered.
		// In the handler for `readable` we call `read()` over and over until all the available data has been read.
		stdin.on("readable", () => {
			let chunk;
			while (null !== (chunk = stdin.read())) {
				chunks.push(chunk);
			}
		});

		// When the streamed data is complete the `end` event will be triggered.
		// In the handler for `end` we join the chunks together and resolve the promise.
		stdin.on("end", () => {
			resolve(chunks.join(""));
		});

		// If there is an `error` event then the handler will reject the promise.
		stdin.on("error", (err) => {
			reject(err);
		});
	});
}
