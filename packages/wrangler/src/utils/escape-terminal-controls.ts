export type EscapeTerminalControlsOptions = {
	/**
	 * Keep the SGR (colour and style) sequences that a runtime's pretty-printer
	 * emits, such as `ESC[32m`, as they are.
	 *
	 * Use this for text that the runtime has already formatted with colours,
	 * where the sequences are not part of the logged data. Only plain colours and
	 * text styles are kept: styles that can hide text (such as conceal) and every
	 * other terminal control are still escaped.
	 */
	preserveSgr?: boolean;
};

// eslint-disable-next-line no-control-regex -- Matches SGR colour and style sequences.
const SGR_SEQUENCE = /(\u001b\[[0-9;]*m)/;

/**
 * Whether an SGR parameter is a plain style or colour: reset, bold, dim, italic,
 * underline, reverse, strikethrough, their resets, and the 16 standard
 * foreground and background colours. Conceal (8), blink, and extended colours
 * are not.
 */
function isPlainSgrParameter(parameter: string): boolean {
	if (parameter === "") {
		return true;
	}
	const code = Number(parameter);
	return (
		code <= 4 ||
		code === 7 ||
		code === 9 ||
		(code >= 22 && code <= 24) ||
		code === 27 ||
		code === 29 ||
		(code >= 30 && code <= 37) ||
		code === 39 ||
		(code >= 40 && code <= 47) ||
		code === 49 ||
		(code >= 90 && code <= 97) ||
		(code >= 100 && code <= 107)
	);
}

function isPlainSgrSequence(sequence: string): boolean {
	return sequence.slice(2, -1).split(";").every(isPlainSgrParameter);
}

/** Escape terminal controls while retaining tabs and readable multiline output. */
export function escapeTerminalControls(
	value: string,
	{ preserveSgr = false }: EscapeTerminalControlsOptions = {}
): string {
	if (preserveSgr) {
		let keptSgr = false;
		// Splitting on a capturing group puts the SGR sequences at the odd indices.
		const escaped = value
			.split(SGR_SEQUENCE)
			.map((part, index) => {
				if (index % 2 === 1 && isPlainSgrSequence(part)) {
					keptSgr = true;
					return part;
				}
				return escapeTerminalControls(part);
			})
			.join("");
		// Don't let a style left open by the logged text leak into later output.
		return keptSgr ? `${escaped}\u001b[0m` : escaped;
	}
	return value.replace(
		// eslint-disable-next-line no-control-regex -- Preserve tabs and line feeds, but render other terminal controls as text.
		/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g,
		(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
	);
}
