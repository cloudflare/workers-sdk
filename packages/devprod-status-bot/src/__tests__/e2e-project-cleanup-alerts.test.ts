import { beforeEach, describe, it, vi } from "vitest";
import { sendMessage } from "../gchat";
import worker from "../index";

vi.mock("../gchat", () => ({ sendMessage: vi.fn() }));

const env = {
	ALERTS_WEBHOOK: "https://chat.example.com/alerts",
} as Env;
const jobUrl = "https://github.com/cloudflare/workers-sdk/actions/runs/1/job/2";
const cleanupEvent = {
	action: "completed",
	repository: { full_name: "cloudflare/workers-sdk" },
	check_run: {
		name: "Cleanup Test Projects",
		app: { slug: "github-actions" },
		conclusion: "failure",
		check_suite: { head_branch: "main" },
		pull_requests: [],
		html_url: jobUrl,
	},
};

async function handleWebhook(body: unknown) {
	return worker.fetch(
		new Request("https://bot.example.com/github", {
			method: "POST",
			body: JSON.stringify(body),
		}),
		env
	);
}

describe("E2E Project Cleanup CI alerts", () => {
	beforeEach(() => {
		vi.mocked(sendMessage).mockClear();
	});

	it.for([
		["failure", "failed"],
		["timed_out", "timed out"],
		["cancelled", "cancelled (possibly timed out)"],
	])(
		"alerts on %s with a link to the job",
		async ([conclusion, wording], { expect }) => {
			await handleWebhook({
				...cleanupEvent,
				check_run: { ...cleanupEvent.check_run, conclusion },
			});

			expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
				env.ALERTS_WEBHOOK,
				{
					text: expect.stringContaining(
						`E2E Project Cleanup ${wording}*\n<${jobUrl}|`
					),
				},
				"-e2e-project-cleanup-failure"
			);
		}
	);

	it.for([
		{ conclusion: "success" },
		{ conclusion: "skipped" },
		{ name: "Another job" },
		{ app: { slug: "another-app" } },
		{
			html_url:
				"https://github.example.com/cloudflare/workers-sdk/actions/runs/1/job/2",
		},
	])("ignores checks that do not match: %j", async (overrides, { expect }) => {
		await handleWebhook({
			...cleanupEvent,
			check_run: { ...cleanupEvent.check_run, ...overrides },
		});

		expect(sendMessage).not.toHaveBeenCalled();
	});

	it.for([
		{ action: "created" },
		{ repository: { full_name: "fork/workers-sdk" } },
	])("ignores other events: %j", async (overrides, { expect }) => {
		await handleWebhook({ ...cleanupEvent, ...overrides });

		expect(sendMessage).not.toHaveBeenCalled();
	});
});
