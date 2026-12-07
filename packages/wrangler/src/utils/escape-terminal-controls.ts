export type EscapeTerminalControlsOptions = {
	/**
	 * Keep SGR (colour and style) sequences such as `ESC[32m` as they are.
	 *
	 * Use this for text that the runtime has already formatted with colours,
	 * where the sequences are not part of the logged data. All other terminal
	 * controls are still escaped.
	 */
	preserveSgr?: boolean;
};

// eslint-disable-next-line no-control-regex -- Matches SGR colour and style sequences.
const SGR_SEQUENCE = /(\u001b\[[0-9;:]*m)/;

/** Escape terminal controls while retaining tabs and readable multiline output. */
export function escapeTerminalControls(
	value: string,
	{ preserveSgr = false }: EscapeTerminalControlsOptions = {}
): string {
	if (preserveSgr) {
		// Splitting on a capturing group puts the SGR sequences at the odd indices.
		return value
			.split(SGR_SEQUENCE)
			.map((part, index) =>
				index % 2 === 1 ? part : escapeTerminalControls(part)
			)
			.join("");
	}
	return value.replace(
		// eslint-disable-next-line no-control-regex -- Preserve tabs and line feeds, but render other terminal controls as text.
		/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g,
		(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
	);
}
