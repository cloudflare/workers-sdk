import { UserError } from "./errors";

/**
 * Removes SQLite's dump wrapper because D1 already runs the SQL in a transaction.
 * @param sql a potentially large string of SQL statements
 * @param scanStatement locates the next complete SQL statement outside comments and literals
 * @returns the initial input without the transaction wrapper or leading BOM
 */
export function trimSqlQuery(
	sql: string,
	scanStatement: (
		sql: string,
		start: number
	) => { end: number | undefined; statementStart: number | undefined }
): string {
	if (sql.startsWith("\uFEFF")) {
		sql = sql.slice(1);
	}
	if (!mayContainTransaction(sql)) {
		return sql;
	}

	let begin: [number, number] | undefined;
	let commit: [number, number] | undefined;
	for (let start = 0; start < sql.length;) {
		const { end, statementStart } = scanStatement(sql, start);
		if (end === undefined) {
			break;
		}
		if (statementStart !== undefined) {
			const statement = sql.slice(statementStart, end);
			if (statement === "BEGIN TRANSACTION;") {
				if (begin) {
					throw new UserError(
						"Wrangler could not process the provided SQL file, as it contains several transactions.\nD1 runs your SQL in a transaction for you.\nPlease export an SQL file from your SQLite database and try again.",
						{
							telemetryMessage:
								"d1 execute sql file contains multiple transactions",
						}
					);
				}
				begin = [statementStart, end];
			} else if (begin && !commit && statement === "COMMIT;") {
				commit = [statementStart, end];
			}
		}
		start = end;
	}
	if (!begin) {
		return sql;
	}
	return (
		sql.slice(0, begin[0]) +
		(commit
			? sql.slice(begin[1], commit[0]) + sql.slice(commit[1])
			: sql.slice(begin[1]))
	);
}

// SQLite dumps can start with PRAGMA statements before the transaction.
export function mayContainTransaction(sql: string): boolean {
	return sql.includes("BEGIN TRANSACTION");
}
