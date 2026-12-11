import { logger } from "../logger";

/**
 * Remove trailing white space from inputs.
 * Matching Wrangler legacy behavior with handling inputs
 */
export function trimTrailingWhitespace(str: string) {
	return str.trimEnd();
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

/**
 * Read a secret value piped into stdin, warning when it is empty.
 *
 * Stdin that isn't a TTY ends at once when nothing is piped in, such as when a
 * command runs from a script, a CI step or a shell without a terminal, or when
 * the command piping the value in prints nothing. The empty value is still
 * returned, because scripts may set an empty secret on purpose and the secret
 * commands are stable, but the warning tells users who didn't mean to upload an
 * empty secret why their Worker may fail later.
 *
 * @returns The raw value read from stdin, which callers trim as before.
 */
export async function readSecretFromStdin(): Promise<string> {
	const value = await readFromStdin();
	if (trimTrailingWhitespace(value) === "") {
		logger.warn(
			"No secret value was provided on stdin, so the secret will be set to an empty string.\n" +
				"If you didn't mean to do this, pipe the secret value into this command, or run it in an interactive terminal to be prompted for it."
		);
	}
	return value;
}
