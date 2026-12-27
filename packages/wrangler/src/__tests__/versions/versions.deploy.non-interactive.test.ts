import {
	writeWranglerConfig,
	runInTempDir,
} from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, test, vi } from "vitest";
import { collectCLIOutput } from "../helpers/collect-cli-output";
import { mockAccountId, mockApiToken } from "../helpers/mock-account-id";
import { mockConsoleMethods } from "../helpers/mock-console";
import { useMockIsTTY } from "../helpers/mock-istty";
import {
	msw,
	mswGetVersion,
	mswListNewDeployments,
	mswListVersions,
} from "../helpers/msw";
import { runWrangler } from "../helpers/run-wrangler";

// In a real non-interactive run (CI, closed stdin) the version picker cannot be
// answered: it is cancelled and Wrangler exits 0 without deploying anything.
// Replace it with a picker that fails loudly, so these tests can tell whether
// the command opened it, without depending on how stdin behaves.
vi.mock(
	"@cloudflare/cli-shared-helpers/interactive",
	async (importOriginal) => {
		const actual =
			await importOriginal<
				typeof import("@cloudflare/cli-shared-helpers/interactive")
			>();
		return {
			...actual,
			inputPrompt: vi.fn(() => {
				throw new Error("The interactive prompt was opened");
			}),
		};
	}
);

describe("versions deploy in a non-interactive context", () => {
	mockAccountId();
	mockApiToken();
	runInTempDir();
	mockConsoleMethods();
	collectCLIOutput();
	const { setIsTTY } = useMockIsTTY();

	beforeEach(() => {
		setIsTTY(false);
		writeWranglerConfig();
		msw.use(mswListNewDeployments, mswListVersions, mswGetVersion());
	});

	// https://github.com/cloudflare/workers-sdk/issues/17885
	test("without a version fails with the missing-version error instead of opening the version picker", async ({
		expect,
	}) => {
		await expect(runWrangler("versions deploy")).rejects.toThrow(
			"You must select at least 1 version to deploy"
		);
	});
});
