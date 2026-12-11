import { Button } from "@cloudflare/kumo";
import { WarningIcon } from "@phosphor-icons/react";
import { Link, type ErrorComponentProps } from "@tanstack/react-router";
import type { WorkersApiResponseCommonFailure } from "../api";
import type { JSX } from "react";

const DEFAULT_ERROR_DESCRIPTION =
	"An unknown error occurred. Please report this issue to Cloudflare.";

/**
 * Extracts a displayable message from a route error, which TanStack Router
 * types as `unknown`. Loaders throw either an `Error` or a failed API response.
 *
 * @param error - The error caught by the route's error boundary.
 * @returns The error's message, if it has one.
 */
function getErrorDetails(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null) {
		return undefined;
	}
	if ("errors" in error) {
		return (error as WorkersApiResponseCommonFailure).errors?.[0]?.message;
	}
	if ("message" in error && typeof error.message === "string") {
		return error.message;
	}
	return undefined;
}

export function ResourceError({ error }: ErrorComponentProps): JSX.Element {
	const details = getErrorDetails(error) ?? DEFAULT_ERROR_DESCRIPTION;

	return (
		<div className="text-text-secondary flex flex-1 flex-col items-center justify-center space-y-4 p-12 text-center">
			<WarningIcon size={48} />

			<h2 className="text-text text-3xl font-bold">Something went wrong</h2>

			<p className="text-text-secondary text-sm font-light">{details}</p>

			<Link to="/">
				<Button variant="secondary">Go home</Button>
			</Link>
		</div>
	);
}
