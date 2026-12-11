import { extractAddressFromString } from "./message-id";
import type { EmailAddress } from "./types";

function quoteDisplayName(name: string): string {
	return `"${name.replace(/["\\]/gu, (character) => `\\${character}`)}"`;
}

interface ParsedAddress {
	address?: string;
	group?: ParsedAddress[];
	name?: string;
}

export function formatParsedAddress(address: ParsedAddress): string {
	if (address.group !== undefined) {
		const members = address.group.map(formatParsedAddress).join(", ");
		if (address.name === undefined || address.name === "") {
			return members;
		}
		return `${quoteDisplayName(address.name)}:${members === "" ? "" : ` ${members}`};`;
	}
	const email = address.address ?? "";
	return address.name === undefined || address.name === ""
		? email
		: `${quoteDisplayName(address.name)} <${email}>`;
}

/**
 * Checks that an address given to the MessageBuilder API is either a string or
 * an `EmailAddress` with string `email` and `name` fields, as production does.
 *
 * @param address - Address passed by the user Worker.
 * @throws {TypeError} If the address is an object missing `email` or `name`.
 */
export function assertEmailAddress(address: string | EmailAddress): void {
	if (typeof address === "string") {
		return;
	}
	if (address === undefined || address === null) {
		throw new TypeError(
			"Cannot initialize EmailAddress with required members from an undefined or null value."
		);
	}
	if (typeof address !== "object") {
		throw new TypeError(
			"Incorrect type: the provided value is not of type 'string or EmailAddress'."
		);
	}
	// Like production, an array is read as an object, so it fails on `name`.
	for (const field of ["name", "email"] as const) {
		if (typeof address[field] !== "string") {
			throw new TypeError(
				`Incorrect type for the '${field}' field on 'EmailAddress': the provided value is not of type 'string'.`
			);
		}
	}
}

export function extractEmailAddress(address: string | EmailAddress): string {
	return typeof address === "string"
		? extractAddressFromString(address)
		: address.email;
}

export function formatEmailAddress(address: string | EmailAddress): string {
	return typeof address === "string"
		? address
		: `${quoteDisplayName(address.name)} <${address.email}>`;
}
