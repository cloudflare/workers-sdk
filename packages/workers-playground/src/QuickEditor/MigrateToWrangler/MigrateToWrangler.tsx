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
					Develop with the Cloudflare CLI
				</Div>
				<Div display="flex" flexDirection="column" maxWidth={700}>
					<Div display="flex" alignItems="baseline" flexWrap="wrap" mt={3}>
						<P>
							Build, preview, and deploy your Workers from the Cloudflare
							command line interface (CLI). Once set up, you’ll be able to
							quickly iterate on Worker code and configuration from your local
							development environment.
							<DocsLink
								ml={2}
								href="https://developers.cloudflare.com/cf/get-started/first-worker/"
							>
								Deploy your first Worker
							</DocsLink>
						</P>
					</Div>
					<Ol ml={0} mt={4} listStyle="none" p={0}>
						<Li my={3} display="flex">
							<StepNumber number={1} active={true} />

							<Div ml={2} flex="1">
								<Heading size={4}>Initialise a new project</Heading>

								<P>
									<A href="https://developers.cloudflare.com/cf/get-started/first-worker/#before-you-begin">
										Install the Cloudflare CLI
									</A>{" "}
									and then run:
								</P>
								<P>
									<CodeBlock code={`$ cf init my-worker`} language="sh" />
								</P>
								<P>
									For framework-based apps, see the{" "}
									<A href="https://developers.cloudflare.com/workers/framework-guides/">
										Workers framework guides
									</A>
									.
								</P>
							</Div>
						</Li>
						<Li my={2} display="flex">
							<StepNumber number={2} active={true} />

							<Div ml={2} flex="1">
								<Heading size={4}>Deploy your project </Heading>
								<P>From your Worker project directory, run:</P>
								<CodeBlock code={`$ cf deploy`} language="sh" />
							</Div>
						</Li>
					</Ol>
					<Div ml={3} mb={4}>
						<Heading size={4}>That’s it! 🎉 </Heading>
						<P mt={3}>
							You’ve now deployed your project via the CLI. To support you along
							your journey developing with the Cloudflare CLI, here are some
							resources:
						</P>
						<Ul mt={3} pl={0} ml={0} listStyle="none">
							<Li mb={2}>
								<A href="https://developers.cloudflare.com/cf/">
									Cloudflare CLI docs
								</A>
							</Li>
							<Li mb={2}>
								<A href="https://developers.cloudflare.com/cf/projects/">
									Develop, build, and deploy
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
