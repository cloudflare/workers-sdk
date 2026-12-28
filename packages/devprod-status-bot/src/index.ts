import dedent from "ts-dedent";
import { sendMessage } from "./gchat";
import type {
	CheckRunCompletedEvent,
	IssueCommentEvent,
	IssuesEvent,
	Schema,
	WebhookEvent,
} from "@octokit/webhooks-types";

async function getBotMessage(ai: Ai, prompt: string) {
	const chat = {
		messages: [
			{
				role: "system",
				content:
					"You are the ANT status bot, a helpful assistant who assists the ANT team by posting helpful updates in Google Chat",
			},
			{
				role: "user",
				content: prompt,
			},
		],
	} satisfies ChatCompletionsMessagesInput;
	const message = (await ai.run("@cf/google/gemma-4-26b-a4b-it", chat)) as {
		choices?: { message: { content: string } }[];
	};
	const content = message.choices?.[0]?.message.content;
	if (!content) {
		return "I'm feeling a bit poorly 🥲—try asking me for a message later!";
	}
	return content;
}

async function isWranglerTeamMember(
	apiToken: string,
	username: string
): Promise<boolean> {
	try {
		const response = await fetch(
			`https://api.github.com/orgs/cloudflare/teams/wrangler/memberships/${username}`,
			{
				headers: {
					"User-Agent": "Cloudflare ANT Status bot",
					Authorization: `Bearer ${apiToken}`,
					Accept: "application/vnd.github+json",
				},
			}
		);

		return response.status === 200;
	} catch (error) {
		// If there's an error checking membership, default to false
		console.error("Error checking team membership:", error);
		return false;
	}
}

async function checkForSecurityIssue(
	ai: Ai,
	apiToken: string,
	message: Schema
): Promise<null | {
	type: "issue" | "pr";
	issueEvent: IssuesEvent | IssueCommentEvent;
	reasoning: string;
}> {
	const result = isIssueOrPREvent(message);
	if (!result) {
		return null;
	}

	if (await isWranglerTeamMember(apiToken, result.event.issue.user.login)) {
		return null;
	}

	// Ignore dependabot updates
	if (result.event.issue.user.login === "dependabot[bot]") {
		return null;
	}

	// Ignore our own bot's PRs (e.g. Version Packages)
	if (result.event.issue.user.login === "workers-devprod") {
		return null;
	}

	const systemRole = dedent`
		## System Role:
		You are an expert Security Triage Analyst and a software developer with deep knowledge of Common Weakness Enumeration (CWE) and security best practices. Your task is to analyze a GitHub Issue and determine the likelihood that it is reporting a genuine security vulnerability or exploit (not just a functional bug).
	`;
	const prompt = dedent`
		## Task
		Analyze the provided GitHub Issue details (Title, Body, Comments, Labels) and classify it into one of two categories: "SECURITY VULNERABILITY" or "GENERAL BUG/FEATURE".

		## Analysis Guidelines
		Focus your analysis on identifying language, context, and details indicative of a security report. Key indicators include, but are not limited to:
		- Impact: Does the issue describe a potential compromise of Confidentiality, Integrity, or Availability (CIA)? (e.g., unauthorized access, data loss, denial of service).
		- Vulnerability Types: Mentions of common exploit classes (e.g., XSS, SQL Injection, Buffer Overflow, RCE, CSRF, insecure deserialization, broken access control, hardcoded secrets).
		- Proof of Concept (PoC): Contains exploit steps, malicious input, stack traces, specific functions used to bypass security controls, or references to attack vectors.
		- Terminology: Use of words like "exploit," "attack," "unauthorized," "bypass," "inject," "tainted," "secret," "leak," "data breach," or "DoS/DDoS."
		- User/Privilege Context: Descriptions of an action an unprivileged user can take to affect privileged resources or other users.

		## GitHub Issue Details:
		Issue Title: ${result.event.issue.title}
		Issue Body: ${result.event.issue.body || ""}
		Changed Comment: ${"comment" in result.event ? result.event.comment.body : "N/A"}

		Look for keywords and patterns that suggest this is a security report, such as:
		- Vulnerability, exploit, security flaw, CVE
		- Authentication bypass, privilege escalation
		- XSS, SQL injection, CSRF, RCE
		- Unauthorized access, data exposure
		- Security disclosure, responsible disclosure

		## Output Format
		Provide your response in the following structured Markdown format:

		\`\`\`
		## Triage Summary
		Classification: [SECURITY VULNERABILITY or GENERAL BUG/FEATURE]
		Confidence Level: [Low, Medium, or High]

		## Rationale
		[Explain in 2-3 concise sentences *why* you chose the classification. Highlight the specific keywords, behavior, or described impact that led to your decision.]

		## Key Security Indicators Found
		* [List specific keywords, code snippets, or user actions from the issue that suggest a vulnerability.]
		* [Example: Describes using a special character in a username to execute a script (XSS).]
		* [Example: Mentions an unauthenticated API endpoint that returns sensitive user data.]
		\`\`\`
	`;

	const { response } = await ai.run(
		"@cf/mistralai/mistral-small-3.1-24b-instruct",
		{
			messages: [
				{ role: "system", content: systemRole },
				{ role: "user", content: prompt },
			],
		}
	);

	if (!response?.includes("SECURITY VULNERABILITY")) {
		return null;
	} else {
		return {
			type: result.type,
			issueEvent: result.event,
			reasoning: response,
		};
	}
}

type ProjectGQLResponse = {
	data: {
		organization: {
			projectV2: {
				id: string;
			};
		};
	};
};
async function getProjectId(apiToken: string) {
	const data = await fetch("https://api.github.com/graphql", {
		headers: {
			"User-Agent": "Cloudflare ANT Status bot",
			Authorization: `Bearer ${apiToken}`,
		},
		method: "POST",
		body: JSON.stringify({
			query: `query{organization(login: "cloudflare") {projectV2(number: 1){id}}}`,
		}),
	}).then((r) => r.json<ProjectGQLResponse>());

	return data.data.organization.projectV2.id;
}
type PRGQLResponse = {
	data: {
		repository: {
			pullRequest: {
				id: string;
			};
		};
	};
};
async function getPRId(apiToken: string, repo: string, number: string) {
	const data = await fetch("https://api.github.com/graphql", {
		headers: {
			"User-Agent": "Cloudflare ANT Status bot",
			Authorization: `Bearer ${apiToken}`,
		},
		method: "POST",
		body: JSON.stringify({
			query: `query {
					  repository(owner: "cloudflare", name: "${repo}") {
						  pullRequest(number: ${number}) {
							  id
						  }
					  }
				  }`,
		}),
	}).then((r) => r.json<PRGQLResponse>());

	return data.data.repository.pullRequest.id;
}

async function addPRToProject(apiToken: string, repo: string, number: string) {
	const projectId = await getProjectId(apiToken);
	const prId = await getPRId(apiToken, repo, number);
	return await fetch("https://api.github.com/graphql", {
		headers: {
			"User-Agent": "Cloudflare ANT Status bot",
			Authorization: `Bearer ${apiToken}`,
		},
		method: "POST",
		body: JSON.stringify({
			query: `mutation {
					  addProjectV2ItemById(input: {
						  projectId: "${projectId}"
						  contentId: "${prId}"
					  }) {
						  item {
							  id
						  }
					  }
				  }`,
		}),
	});
}

function isIssueOrPREvent(
	message: WebhookEvent
): { type: "issue" | "pr"; event: IssuesEvent | IssueCommentEvent } | null {
	if (
		"issue" in message &&
		(message.action === "opened" ||
			message.action === "reopened" ||
			message.action === "edited")
	) {
		const isPR = "pull_request" in message.issue;
		return {
			type: isPR ? "pr" : "issue",
			event: message as IssuesEvent | IssueCommentEvent,
		};
	}
	return null;
}

// Repository advisory event type (not yet in @octokit/webhooks-types)
interface RepositoryAdvisoryEvent {
	action: "reported" | "published";
	repository_advisory: {
		ghsa_id: string;
		html_url: string;
		summary: string;
		description: string;
	};
}

function isRepositoryAdvisoryEvent(
	message: WebhookEvent
): RepositoryAdvisoryEvent | null {
	if (
		"repository_advisory" in message &&
		"action" in message &&
		message.action === "reported"
	) {
		return message as RepositoryAdvisoryEvent;
	}
	return null;
}

/**
 * Returns the issue event if a new issue was opened with the `api` label, or
 * if the `api` label was just added to an existing issue. Returns null
 * otherwise.
 */
function isApiLabeledIssueEvent(message: WebhookEvent): IssuesEvent | null {
	if (!("issue" in message) || !("action" in message)) {
		return null;
	}
	if ("pull_request" in message.issue) {
		return null;
	}

	const event = message as IssuesEvent;

	if (event.action === "opened") {
		const hasApiLabel = event.issue.labels?.some(
			(label) => label.name === "api"
		);
		return hasApiLabel ? event : null;
	}

	if (event.action === "labeled" && event.label?.name === "api") {
		return event;
	}

	return null;
}

function isCheckRunCompleted(
	message: WebhookEvent
): message is CheckRunCompletedEvent {
	return (
		"action" in message &&
		message.action === "completed" &&
		"check_run" in message
	);
}

/** Returns the cleanup outcome and its validated GitHub Actions job URL if an alert is needed. */
function getE2EProjectCleanupFailure(message: WebhookEvent) {
	if (
		!isCheckRunCompleted(message) ||
		message.repository?.full_name !== "cloudflare/workers-sdk"
	) {
		return null;
	}

	const checkRun = message.check_run;
	if (
		checkRun?.app?.slug !== "github-actions" ||
		checkRun.name !== "Cleanup Test Projects" ||
		(checkRun.conclusion !== "failure" &&
			checkRun.conclusion !== "timed_out" &&
			checkRun.conclusion !== "cancelled")
	) {
		return null;
	}

	const jobUrl = checkRun.html_url;
	if (
		typeof jobUrl !== "string" ||
		!/^https:\/\/github\.com\/cloudflare\/workers-sdk\/actions\/runs\/[0-9]+\/job\/[0-9]+$/.test(
			jobUrl
		)
	) {
		return null;
	}

	return { jobUrl, conclusion: checkRun.conclusion };
}

/**
 * Returns information about a failed Version Packages PR check run, or null if the event is not relevant.
 */
function isVersionPackagesPRCheckRun(message: WebhookEvent): {
	checkRun: CheckRunCompletedEvent["check_run"];
	prNumber: number;
	owner: string;
	repo: string;
} | null {
	if (!isCheckRunCompleted(message)) {
		return null;
	}

	const checkRun = message.check_run;

	// Only process failures and timeouts (not cancelled)
	if (
		checkRun.conclusion !== "failure" &&
		checkRun.conclusion !== "timed_out"
	) {
		return null;
	}

	// Check if this is from the changeset-release/main branch
	if (checkRun.check_suite.head_branch !== "changeset-release/main") {
		return null;
	}

	// Get the PR number from pull_requests array
	const pr = checkRun.pull_requests[0];
	if (!pr) {
		return null;
	}

	return {
		checkRun,
		prNumber: pr.number,
		owner: message.repository.owner.login,
		repo: message.repository.name,
	};
}

/**
 * Summary jobs deliberately fail when a dependency is cancelled to keep branch
 * protection intact. Only suppress their alerts when all their dependencies
 * either passed or were cancelled, so genuine failures still get reported.
 */
async function isCancelledTestSummary(
	apiToken: string,
	{
		checkRun,
		owner,
		repo,
	}: {
		checkRun: CheckRunCompletedEvent["check_run"];
		owner: string;
		repo: string;
	}
): Promise<boolean> {
	if (checkRun.conclusion !== "failure" || checkRun.name !== "Tests") {
		return false;
	}

	// This webhook endpoint also receives unverified input. Limit the new
	// PAT-authenticated lookup to this repository and a valid check suite ID.
	if (
		owner !== "cloudflare" ||
		repo !== "workers-sdk" ||
		!Number.isSafeInteger(checkRun.check_suite.id) ||
		checkRun.check_suite.id <= 0
	) {
		return false;
	}

	type CheckResult = { name: string; conclusion: string | null };
	const dependencies: CheckResult[] = [];
	let fetchedCount = 0;

	try {
		for (let page = 1; ; page++) {
			const response = await fetch(
				`https://api.github.com/repos/cloudflare/workers-sdk/check-suites/${checkRun.check_suite.id}/check-runs?per_page=100&page=${page}`,
				{
					headers: {
						"User-Agent": "Cloudflare ANT Status bot",
						Authorization: `Bearer ${apiToken}`,
						Accept: "application/vnd.github+json",
					},
				}
			);
			if (!response.ok) {
				throw new Error(`GitHub check runs request failed: ${response.status}`);
			}
			const { check_runs, total_count } = await response.json<{
				check_runs: CheckResult[];
				total_count: number;
			}>();
			dependencies.push(
				...check_runs.filter((check) =>
					check.name.startsWith("Test partition (")
				)
			);
			fetchedCount += check_runs.length;
			if (fetchedCount >= total_count) {
				break;
			}
			if (check_runs.length < 100) {
				return false;
			}
		}
	} catch (error) {
		// Keep the alert if GitHub cannot confirm this is cancellation-only.
		console.error("Error checking cancelled test dependencies:", error);
		return false;
	}

	return (
		dependencies.some((check) => check.conclusion === "cancelled") &&
		dependencies.every(
			(check) =>
				check.conclusion === "success" || check.conclusion === "cancelled"
		)
	);
}

async function sendSecurityAlert(
	webhookUrl: string,
	{
		type,
		issueEvent,
		reasoning,
	}: {
		type: "issue" | "pr";
		issueEvent: IssuesEvent | IssueCommentEvent;
		reasoning: string;
	}
) {
	const itemType = type === "pr" ? "PR" : "Issue";

	return sendMessage(
		webhookUrl,
		{
			cardsV2: [
				{
					cardId: "unique-card-id",
					card: {
						header: {
							title: `🚨 Potential Security ${itemType} Detected`,
							subtitle: `${itemType} #${issueEvent.issue.number} in ${issueEvent.repository.full_name}`,
							imageUrl: issueEvent.issue.user.avatar_url,
							imageType: "CIRCLE",
							imageAltText: "Reporter Avatar",
						},
						sections: [
							{
								collapsible: false,
								widgets: [
									{
										textParagraph: {
											text: `<b>Title:</b> ${issueEvent.issue.title}\n\n<b>Reporter:</b> ${issueEvent.issue.user.login}`,
										},
									},
									{
										buttonList: {
											buttons: [
												{
													text: `View ${itemType}`,
													onClick: {
														openLink: {
															url: issueEvent.issue.html_url,
														},
													},
												},
											],
										},
									},
								],
							},
							{
								collapsible: true,
								uncollapsibleWidgetsCount: 0,
								widgets: [
									{
										textParagraph: {
											text: reasoning,
										},
									},
								],
							},
						],
					},
				},
			],
		},
		"-security-alert-" + issueEvent.issue.number
	);
}

async function sendRepositoryAdvisoryAlert(
	webhookUrl: string,
	advisoryEvent: RepositoryAdvisoryEvent
) {
	const advisory = advisoryEvent.repository_advisory;

	return sendMessage(
		webhookUrl,
		{
			cardsV2: [
				{
					cardId: "unique-card-id",
					card: {
						header: {
							title: `🔐 Repository Security Advisory Reported`,
							subtitle: advisory.summary,
						},
						sections: [
							{
								collapsible: true,
								widgets: [
									{
										textParagraph: {
											text: advisory.description,
										},
									},
								],
							},
							{
								collapsible: false,
								widgets: [
									{
										buttonList: {
											buttons: [
												{
													text: "View Advisory",
													onClick: {
														openLink: {
															url: advisory.html_url,
														},
													},
												},
											],
										},
									},
								],
							},
						],
					},
				},
			],
		},
		"-repository-advisory-" + advisory.ghsa_id
	);
}

async function sendApiIssueAlert(webhookUrl: string, event: IssuesEvent) {
	return sendMessage(
		webhookUrl,
		{
			cardsV2: [
				{
					cardId: "api-issue-" + event.issue.number,
					card: {
						header: {
							title: `🏷️ New api-labeled issue`,
							subtitle: `#${event.issue.number} in ${event.repository.full_name}`,
							imageUrl: event.issue.user.avatar_url,
							imageType: "CIRCLE",
							imageAltText: "Reporter Avatar",
						},
						sections: [
							{
								collapsible: false,
								widgets: [
									{
										textParagraph: {
											text: `<b>Title:</b> ${event.issue.title}\n\n<b>Reporter:</b> ${event.issue.user.login}`,
										},
									},
									{
										buttonList: {
											buttons: [
												{
													text: "View Issue",
													onClick: {
														openLink: {
															url: event.issue.html_url,
														},
													},
												},
											],
										},
									},
								],
							},
						],
					},
				},
			],
		},
		"-api-issue-" + event.issue.number
	);
}

/**
 * Formats a duration given start and end timestamps as a string in "Mins Secs" format.
 */
function formatDuration(startedAt: string, completedAt: string): string {
	const start = new Date(startedAt).getTime();
	const end = new Date(completedAt).getTime();
	const durationMs = end - start;
	const minutes = Math.floor(durationMs / 60000);
	const seconds = Math.floor((durationMs % 60000) / 1000);
	return `${minutes}m ${seconds}s`;
}

async function sendVersionPackagesCIFailureAlert(
	webhookUrl: string,
	{
		checkRun,
		prNumber,
		owner,
		repo,
	}: {
		checkRun: CheckRunCompletedEvent["check_run"];
		prNumber: number;
		owner: string;
		repo: string;
	}
) {
	const conclusionEmoji = checkRun.conclusion === "timed_out" ? "⏱️" : "❌";
	const conclusionText =
		checkRun.conclusion === "timed_out" ? "Timed out" : "Failed";

	return sendMessage(
		webhookUrl,
		{
			cardsV2: [
				{
					cardId: `vp-ci-failure-${checkRun.id}`,
					card: {
						header: {
							title: `${conclusionEmoji} CI Check ${conclusionText} on Version Packages PR`,
							subtitle: `PR #${prNumber} in ${owner}/${repo}`,
						},
						sections: [
							{
								collapsible: false,
								widgets: [
									{
										textParagraph: {
											text: `<b>Check:</b> ${checkRun.name}\n<b>Conclusion:</b> ${conclusionText}\n<b>Duration:</b> ${formatDuration(checkRun.started_at, checkRun.completed_at)}`,
										},
									},
									{
										buttonList: {
											buttons: [
												{
													text: "View Check Run",
													onClick: {
														openLink: {
															url: checkRun.html_url,
														},
													},
												},
												{
													text: "View PR",
													onClick: {
														openLink: {
															url: `https://github.com/${owner}/${repo}/pull/${prNumber}`,
														},
													},
												},
											],
										},
									},
								],
							},
						],
					},
				},
			],
		},
		`-vp-ci-failure-pr-${prNumber}`
	);
}

async function sendUpcomingMeetingMessage(webhookUrl: string, ai: Ai) {
	const message = await getBotMessage(
		ai,
		"Write a very short informative message reminding team members to check the meeting notes and add anything they want to discuss to the agenda. Make it fun and quirky!"
	);

	await sendMessage(
		webhookUrl,
		{
			cardsV2: [
				{
					cardId: "unique-card-id",
					card: {
						header: {
							title: "📋 Upcoming meeting!",
						},
						sections: [
							{
								widgets: [
									{
										textParagraph: {
											text: message,
										},
									},
									{
										columns: {
											columnItems: [
												{
													horizontalSizeStyle: "FILL_MINIMUM_SPACE",
													horizontalAlignment: "START",
													verticalAlignment: "TOP",
													widgets: [
														{
															buttonList: {
																buttons: [
																	{
																		text: "Open Meeting Notes",
																		onClick: {
																			openLink: {
																				url: "https://cflare.co/ant-meeting-notes",
																			},
																		},
																	},
																],
															},
														},
													],
												},
											],
										},
									},
								],
							},
						],
					},
				},
			],
		},
		"meeting-notes"
	);
	await sendMessage(
		webhookUrl,
		{
			text: "cc <users/all>",
		},
		"meeting-notes"
	);
}

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/release-failure") {
			if (request.headers.get("X-Auth-Header") !== env.PRESHARED_SECRET) {
				return new Response("Not allowed", { status: 401 });
			}
			const body = await request.json<{
				status: { label: string; details: string }[];
				url: string;
			}>();
			await sendMessage(
				env.PROD_TEAM_ONLY_WEBHOOK,
				{
					cardsV2: [
						{
							cardId: "unique-card-id",
							card: {
								header: {
									title: "🚨 A workers-sdk release failed!",
								},
								sections: [
									{
										widgets: [
											{
												columns: {
													columnItems: [
														{
															horizontalSizeStyle: "FILL_MINIMUM_SPACE",
															horizontalAlignment: "START",
															verticalAlignment: "TOP",
															widgets: [
																{
																	buttonList: {
																		buttons: [
																			{
																				text: "Open Workflow run",
																				onClick: {
																					openLink: {
																						url: body.url,
																					},
																				},
																			},
																		],
																	},
																},
															],
														},
													],
												},
											},
										],
									},
									{
										collapsible: true,
										uncollapsibleWidgetsCount: 3,
										widgets: body.status.map(({ label, details }) => {
											const emoji = "🔴";

											return [
												{
													columns: {
														columnItems: [
															{
																horizontalSizeStyle: "FILL_AVAILABLE_SPACE",
																horizontalAlignment: "START",
																verticalAlignment: "CENTER",
																widgets: [
																	{
																		textParagraph: {
																			text: `${emoji} <b>${label}:</b> ${details}`,
																		},
																	},
																],
															},
														],
													},
												},
											];
										}),
									},
								],
							},
						},
					],
				},
				crypto.randomUUID()
			);
		}

		if (url.pathname === "/github") {
			const body = await request.json<WebhookEvent>();

			const maybeSecurityIssue = await checkForSecurityIssue(
				env.AI,
				env.GITHUB_PAT,
				body
			);
			// Flags suspicious issues/PRs for review
			if (maybeSecurityIssue) {
				await sendSecurityAlert(env.ALERTS_WEBHOOK, maybeSecurityIssue);
			}
			// Notifies when a repository advisory is reported to workers-sdk
			const maybeRepositoryAdvisory = isRepositoryAdvisoryEvent(body);
			if (maybeRepositoryAdvisory) {
				await sendRepositoryAdvisoryAlert(
					env.ALERTS_WEBHOOK,
					maybeRepositoryAdvisory
				);
			}
			// Notifies when a CI check fails on the Version Packages PR, except for
			// summary failures caused only by cancelled prerequisites.
			const maybeVersionPackagesFailure = isVersionPackagesPRCheckRun(body);
			if (
				maybeVersionPackagesFailure &&
				!(await isCancelledTestSummary(
					env.GITHUB_PAT,
					maybeVersionPackagesFailure
				))
			) {
				await sendVersionPackagesCIFailureAlert(
					env.ALERTS_WEBHOOK,
					maybeVersionPackagesFailure
				);
			}
			const cleanupFailure = getE2EProjectCleanupFailure(body);
			if (cleanupFailure) {
				const { jobUrl, conclusion } = cleanupFailure;
				const titles = {
					failure: "❌ *E2E Project Cleanup failed*",
					timed_out: "⏱️ *E2E Project Cleanup timed out*",
					cancelled: "⚠️ *E2E Project Cleanup cancelled (possibly timed out)*",
				};
				await sendMessage(
					env.ALERTS_WEBHOOK,
					{
						text: `${titles[conclusion]}\n<${jobUrl}|View Cleanup Test Projects job>`,
					},
					"-e2e-project-cleanup-failure"
				);
			}
			// Notifies when an issue is opened with the `api` label, or the `api` label is added to an existing issue
			const maybeApiIssue = isApiLabeledIssueEvent(body);
			if (maybeApiIssue) {
				await sendApiIssueAlert(env.API_ISSUES_WEBHOOK, maybeApiIssue);
			}
		}

		if (url.pathname.startsWith("/pr-project") && request.method === "POST") {
			const [_, _prefix, _repo, prNumber] = url.pathname.split("/");
			return await addPRToProject(
				env.GITHUB_PAT,
				"workers-sdk",
				prNumber.replaceAll(/[^0-9]/g, "-")
			);
		}

		if (url.pathname === "/logo.png") {
			return new Response(await (await import("./status-bot.png")).default, {
				headers: {
					"Content-Type": "image/png",
				},
			});
		}

		return new Response("");
	},

	async scheduled(controller, env): Promise<void> {
		if (controller.cron === "0 12 * * MON,WED,FRI") {
			await sendUpcomingMeetingMessage(env.PROD_TEAM_ONLY_WEBHOOK, env.AI);
		}
	},
} satisfies ExportedHandler<Env>;
