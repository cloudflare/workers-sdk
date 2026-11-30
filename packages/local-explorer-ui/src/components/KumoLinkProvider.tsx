import { LinkProvider, type LinkComponentProps } from "@cloudflare/kumo"
import { useRouter } from "@tanstack/react-router";
import { forwardRef, } from "react"
import type { ReactNode ,MouseEvent, JSX } from "react"

function isInternalHref(href: string): boolean {
	if (href.startsWith('#')) {
		return false
	}
	try {
		const url = new URL(href, window.location.origin);
		return url.origin === window.location.origin;
	} catch {
		return false;
	}
}

const RouterLinkAdapter = forwardRef<HTMLAnchorElement, LinkComponentProps>(
	function RouterLinkAdapter({ href, onClick, target, ...props}, ref) {
		const router = useRouter();

		const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
			onClick?.(e);
			if (
				e.defaultPrevented ||
				!href ||
				!isInternalHref(href) ||
				(target && target !== "_self") ||
				e.currentTarget.hasAttribute("download") ||
				e.metaKey ||
								e.ctrlKey ||
								e.shiftKey ||
								e.altKey ||
								e.button !== 0
			) {
				return;
			}

			e.preventDefault()
			void router.navigate({ href })
		}
		return (<a
			{...props}
			href={href}
			onClick={handleClick}
			ref={ref}
			target={target}
		/>)
	}
)

export function KumoLinkProvider({
	children,
}: { children: ReactNode }): JSX.Element {
	return (
		<LinkProvider component={RouterLinkAdapter}>{children}</LinkProvider>
	)
}
