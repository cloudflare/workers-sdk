/** Escape terminal controls while retaining tabs and readable multiline output. */
export function escapeTerminalControls(value: string): string {
	return value.replace(
		// eslint-disable-next-line no-control-regex -- Preserve tabs and line feeds, but render other terminal controls as text.
		/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g,
		(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
	);
}
