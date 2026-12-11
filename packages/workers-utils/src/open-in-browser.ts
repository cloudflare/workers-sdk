import type { Logger } from "./logger";

/**
 * Wrapper around the `open` package that gracefully handles environments where
 * a browser opener (e.g. `xdg-open` on Linux) is unavailable or fails to
 * launch. In those cases the URL is printed so the user can copy-paste it
 * manually, rather than crashing the flow.
 *
 * The consumer's `logger` is passed in rather than imported: this package is
 * shared across CLIs and has no logger singleton of its own.
 *
 * @param url the URL to point the browser at
 * @param logger the consumer's logger, used to surface the manual-open fallback
 */
export async function openInBrowser(
	url: string,
	logger: Logger
): Promise<void> {
	try {
		// Imported lazily so that merely importing this module (e.g. via the
		// package barrel) does not eagerly pull `open` — and its default
		// `node:child_process` import — into every consumer's module graph.
		const { default: open } = await import("open");
		const childProcess = await open(url);
		childProcess.on("error", (err) => {
			handleBrowserOpenError(url, err, logger);
		});
	} catch (err) {
		handleBrowserOpenError(url, err, logger);
	}
}

function getErrorCode(err: unknown): string | undefined {
	if (typeof err === "object" && err !== null && "code" in err) {
		const code = (err as { code?: unknown }).code;
		return typeof code === "string" ? code : undefined;
	}
	return undefined;
}

function handleBrowserOpenError(
	url: string,
	err: unknown,
	logger: Logger
): void {
	const isEnoent = getErrorCode(err) === "ENOENT";
	const hint =
		process.platform === "linux" && isEnoent
			? " You may need to install `xdg-utils` (e.g. `apt install xdg-utils`) or set a default browser."
			: "";
	logger.warn(
		`Failed to open a browser automatically.${hint}\n` +
			`Please visit the following URL in your browser:\n${url}`
	);
	logger.debug(err instanceof Error ? (err.stack ?? String(err)) : String(err));
}
