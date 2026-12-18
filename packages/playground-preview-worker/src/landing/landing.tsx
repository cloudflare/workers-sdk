import {
	Badge,
	Button,
	CloudflareLogo,
	LayerCard,
	Link,
	Text,
} from "@cloudflare/kumo";
import { CheckIcon, CopyIcon } from "@phosphor-icons/react";
import {
	Fragment,
	useEffect,
	useRef,
	useState,
	type JSX,
	type RefObject,
} from "react";
import claudeIcon from "./agents/claude.svg";
import codexIcon from "./agents/codex.svg";
import cursorIcon from "./agents/cursor.svg";
import opencodeIcon from "./agents/opencode.svg";

const COMMANDS = [
	{
		command: "npx cf init",
		label: "Create a Worker",
	},
	{
		command: "npx cf dev",
		label: "Run locally in your new project directory",
	},
	{
		command: "npx cf deploy --temporary-account",
		label: "Deploy to a temporary account",
	},
] as const satisfies Array<{
	command: string;
	label: string;
}>;

// Monochrome logos are drawn as masks so they take the theme's text colour.
const AGENTS = [
	{ icon: claudeIcon, monochrome: false, name: "Claude Code" },
	{ icon: codexIcon, monochrome: true, name: "Codex" },
	{ icon: cursorIcon, monochrome: true, name: "Cursor" },
	{ icon: opencodeIcon, monochrome: true, name: "OpenCode" },
] as const satisfies Array<{
	icon: string;
	monochrome: boolean;
	name: string;
}>;

const AGENT_PROMPT = `Run cf init in an interactive terminal and choose a new project directory. If your terminal doesn’t support prompts, ask me to run cf init and tell you the project directory. Make the Worker return “Hello from Cloudflare Workers!” Run cf dev from that directory to verify the greeting locally.

If I ask you to deploy, check whether cf is signed in. If it is, pause and tell me. Otherwise, run cf deploy --temporary-account, verify the live Worker, and give me its URL and private claim link.`;

const COPIED_RESET_MS = 1500;

/** Landing page that points former Playground users at the `cf` CLI. */
export function Landing(): JSX.Element {
	return (
		<div className="flex min-h-svh flex-col">
			<header className="border-kumo-line bg-kumo-base border-b">
				<div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-3 px-6">
					<a
						className="text-kumo-default flex items-center gap-2 rounded-md text-base font-semibold"
						href="https://www.cloudflare.com/products/workers/"
					>
						<CloudflareLogo
							aria-hidden="true"
							className="w-9"
							variant="glyph"
						/>
						Workers
					</a>
					<span aria-hidden="true" className="bg-kumo-line h-5 w-px" />
					<span className="text-kumo-subtle text-sm">Playground</span>
				</div>
			</header>
			<main className="relative flex flex-1 items-center overflow-hidden">
				<div aria-hidden="true" className="hero-grid absolute inset-0" />
				<div className="relative mx-auto grid w-full max-w-6xl grid-cols-1 items-center gap-10 px-6 py-14 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1fr)] lg:gap-16 lg:py-24">
					<Intro />
					<AgentPrompt />
				</div>
			</main>
		</div>
	);
}

function Intro(): JSX.Element {
	return (
		<section aria-labelledby="page-title" className="flex flex-col gap-6">
			<div className="flex flex-col gap-4">
				<Badge variant="outline">Browser Playground retired</Badge>
				<h1
					className="text-kumo-default text-5xl font-semibold sm:text-6xl"
					id="page-title"
				>
					Try Workers
					<br />
					with{" "}
					<code className="text-kumo-brand font-mono text-[0.9em]">cf</code>
				</h1>
				<p className="text-kumo-subtle max-w-lg text-pretty">
					Use the Cloudflare CLI to build a Worker locally and deploy it to a
					temporary account.
				</p>
			</div>
			<LayerCard>
				<LayerCard.Secondary>
					Get started from your terminal
				</LayerCard.Secondary>
				<LayerCard.Primary className="px-4 py-3">
					<ol className="flex flex-col gap-4">
						{COMMANDS.map(({ command, label }, index) => (
							<li className="flex items-start gap-3" key={command}>
								<span aria-hidden="true" className="flex h-lh items-center">
									<span className="bg-kumo-fill text-kumo-default flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-medium">
										{index + 1}
									</span>
								</span>
								<div className="flex min-w-0 flex-1 flex-col gap-1.5">
									<Text variant="secondary">{label}</Text>
									<CommandRow command={command} />
								</div>
							</li>
						))}
					</ol>
				</LayerCard.Primary>
			</LayerCard>
			<Text>
				{/* Kumo makes links with an external icon inline-flex, which strands the icon when the text wraps. */}
				<Link
					className="inline!"
					href="https://github.com/cloudflare/developer-platform/issues/219"
				>
					Want the Playground back? Tell us how you used{" "}
					<span className="whitespace-nowrap">
						it
						<Link.ExternalIcon className="link-external-icon ml-[0.1875em] inline align-[-0.125em]" />
					</span>
				</Link>
			</Text>
		</section>
	);
}

/**
 * Command with a copy button. The command wraps rather than truncating so it
 * stays readable on narrow screens.
 */
function CommandRow({ command }: { command: string }): JSX.Element {
	const { copy, status, targetRef } = useCopyToClipboard<HTMLElement>(command);

	return (
		<div>
			<div className="ring-kumo-line bg-kumo-base flex items-start gap-2 rounded-lg py-0.5 pr-0.5 pl-3 ring">
				<code
					className="text-kumo-default min-w-0 flex-1 py-[3px] font-mono wrap-break-word"
					ref={targetRef}
				>
					{/* Wrap between arguments, not at the hyphens inside flags. */}
					{command.split(" ").map((part, index) => (
						<Fragment key={index}>
							{index > 0 && " "}
							<span className="whitespace-nowrap">{part}</span>
						</Fragment>
					))}
				</code>
				<Button
					aria-label={`Copy ${command}`}
					icon={status === "copied" ? CheckIcon : CopyIcon}
					onClick={copy}
					shape="square"
					size="sm"
					variant="ghost"
				/>
			</div>
			<CopyStatusMessage className="mt-1.5" status={status} />
		</div>
	);
}

/**
 * Agent prompt card. The "Copy prompt" button and its coding agent icons follow
 * the "Copy prompt" button on the Cloudflare Docs homepage
 * (https://developers.cloudflare.com/).
 */
function AgentPrompt(): JSX.Element {
	const {
		copy: copyPrompt,
		status,
		targetRef: promptRef,
	} = useCopyToClipboard<HTMLPreElement>(AGENT_PROMPT);

	return (
		<section aria-labelledby="prompt-title" className="min-w-0">
			<LayerCard className="shadow-xl shadow-black/5">
				<LayerCard.Secondary className="my-0 flex-col items-start gap-0.5 py-3">
					<h2
						className="text-kumo-default text-lg font-semibold"
						id="prompt-title"
					>
						Agent prompt
					</h2>
					<Text variant="secondary">Paste this into your coding agent.</Text>
				</LayerCard.Secondary>
				<LayerCard.Primary className="px-4 py-3">
					<pre
						className="text-kumo-default font-mono text-base leading-relaxed text-wrap wrap-break-word"
						ref={promptRef}
					>
						{AGENT_PROMPT}
					</pre>
				</LayerCard.Primary>
				<LayerCard.Secondary className="my-0 flex-wrap justify-between gap-3 py-3">
					<ul aria-label="Works with" className="flex items-center gap-1.5">
						{AGENTS.map(({ icon, monochrome, name }) => (
							<li
								className="ring-kumo-line bg-kumo-base flex size-7 items-center justify-center rounded-md ring"
								key={name}
								title={name}
							>
								{monochrome ? (
									<span
										aria-label={name}
										className="text-kumo-default size-4 bg-current mask-contain mask-center mask-no-repeat"
										role="img"
										style={{ maskImage: `url("${icon}")` }}
									/>
								) : (
									<img alt={name} className="size-4" src={icon} />
								)}
							</li>
						))}
					</ul>
					<Button
						icon={status === "copied" ? CheckIcon : CopyIcon}
						onClick={copyPrompt}
						variant="primary"
					>
						{status === "copied" ? "Prompt copied" : "Copy prompt"}
					</Button>
				</LayerCard.Secondary>
			</LayerCard>
			<CopyStatusMessage className="mt-3 text-center" status={status} />
		</section>
	);
}

type CopyStatus = "idle" | "copied" | "failed";

/**
 * Copies `text` to the clipboard. If the browser denies clipboard access, the
 * target element's text is selected so it can be copied with the keyboard.
 *
 * @param text - The text to copy.
 * @returns The copy handler, the current status, and a ref for the element to
 * select on failure.
 */
function useCopyToClipboard<T extends HTMLElement>(
	text: string
): {
	copy: () => Promise<void>;
	status: CopyStatus;
	targetRef: RefObject<T | null>;
} {
	const targetRef = useRef<T>(null);

	const [status, setStatus] = useState<CopyStatus>("idle");

	useEffect(() => {
		if (status !== "copied") {
			return;
		}

		const reset = window.setTimeout(() => setStatus("idle"), COPIED_RESET_MS);
		return () => window.clearTimeout(reset);
	}, [status]);

	async function copy(): Promise<void> {
		try {
			await navigator.clipboard.writeText(text);
			setStatus("copied");
		} catch {
			if (targetRef.current) {
				window.getSelection()?.selectAllChildren(targetRef.current);
			}
			setStatus("failed");
		}
	}

	return { copy, status, targetRef };
}

/** Announces copy results, and shows the keyboard fallback when copying fails. */
function CopyStatusMessage({
	className,
	status,
}: {
	className: string;
	status: CopyStatus;
}): JSX.Element {
	return (
		<p
			className={
				status === "failed" ? `text-kumo-danger ${className}` : "sr-only"
			}
			role="status"
		>
			{status === "copied" && "Copied to clipboard."}
			{status === "failed" && "Copy the selected text with your keyboard."}
		</p>
	);
}
