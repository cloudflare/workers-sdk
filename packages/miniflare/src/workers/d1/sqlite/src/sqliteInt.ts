// TypeScript port of parts of src/sqliteInt.h from SQLite 3.53.4.

import { ctype } from "./global";

// https://github.com/sqlite/sqlite/blob/b09c88c14082339b66c7b7158d609a771e64ca69/src/sqliteInt.h#L613
export const SQLITE_DIGIT_SEPARATOR = 0x5f; /* '_' */

// Port of the ASCII versions of the character class macros.
// https://github.com/sqlite/sqlite/blob/b09c88c14082339b66c7b7158d609a771e64ca69/src/sqliteInt.h#L4684-L4688
export function sqlite3Isspace(x: number): boolean {
	return (ctype(x) & 0x01) !== 0;
}
export function sqlite3Isdigit(x: number): boolean {
	return (ctype(x) & 0x04) !== 0;
}
export function sqlite3Isxdigit(x: number): boolean {
	return (ctype(x) & 0x08) !== 0;
}
