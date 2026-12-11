import CodeBlock from "@cloudflare/component-code-block";
import { Heading } from "@cloudflare/component-heading";
import { A, Div, Li, Ol, P, Ul } from "@cloudflare/elements";
import { DocsLink } from "./DocsLink";
import { StepNumber } from "./StepNumber";

export function MigrateToWranglerGuide() {
	return (
		<Div display="flex" flexDirection="column" mx="auto" width="90%" py={4}>
			<>
				<Div fontSize={4} fontWeight={700}>
					Develop with the Cloudflare CLI (cf)
				</Div>
				<Div display="flex" flexDirection="column" maxWidth={700}>
					<Div display="flex" alignItems="baseline" flexWrap="wrap" mt={3}>
						<P>
							Build, preview, and deploy your Workers from the Cloudflare
							command line interface (CLI). Once set up, you’ll be able to
							quickly iterate on Worker code and configuration from your local
							development environment.
							<DocsLink ml={2} href="https://developers.cloudflare.com/cf/">
								Using the Cloudflare CLI (cf)
							</DocsLink>
						</P>
					</Div>
					<Ol ml={0} mt={4} listStyle="none" p={0}>
						<Li my={3} display="flex">
							<StepNumber number={1} active={true} />

							<Div ml={2} flex="1">
								<Heading size={4}>Initialise a new project</Heading>

								<P>
									<CodeBlock code={`$ npx cf init my-worker`} language="sh" />
								</P>
							</Div>
						</Li>
						<Li my={2} display="flex">
							<StepNumber number={2} active={true} />

							<Div ml={2} flex="1">
								<Heading size={4}>Deploy your project </Heading>
								<P>
									Sign in to your Cloudflare account, then deploy from your
									project directory:
								</P>
								<CodeBlock
									code={`$ cd my-worker\n$ npx cf auth login\n$ npx cf deploy`}
									language="sh"
								/>
							</Div>
						</Li>
					</Ol>
					<Div ml={3} mb={4}>
						<Heading size={4}>That’s it! 🎉 </Heading>
						<P mt={3}>
							You’ve now deployed your project via the CLI. To support you along
							your journey developing with Cloudflare&apos;s CLI tool, cf, here
							are some resources:
						</P>
						<Ul mt={3} pl={0} ml={0} listStyle="none">
							<Li mb={2}>
								<A href="https://developers.cloudflare.com/cf/projects/">
									Develop, build, and deploy with cf
								</A>
							</Li>
							<Li mb={2}>
								<A href="https://developers.cloudflare.com/cf/projects/cloudflare-config/">
									cloudflare.config.ts Configuration
								</A>
							</Li>
						</Ul>
					</Div>
				</Div>
			</>
		</Div>
	);
}

export default MigrateToWranglerGuide;
