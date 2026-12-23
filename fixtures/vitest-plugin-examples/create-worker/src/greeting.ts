export function formatGreeting(
	greeting: string,
	name: string,
	tenant?: string
): string {
	const suffix = tenant === undefined ? "" : ` (from ${tenant})`;
	return `${greeting}, ${name}!${suffix}`;
}

export async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text)
	);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}
