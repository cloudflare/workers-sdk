/** Event types Artifacts publishes to subscriptions. */
export const ARTIFACTS_EVENT_TYPES = [
	"cf.artifacts.repo.created",
	"cf.artifacts.repo.deleted",
	"cf.artifacts.repo.forked",
	"cf.artifacts.repo.imported",
	"cf.artifacts.repo.pushed",
	"cf.artifacts.repo.cloned",
	"cf.artifacts.repo.fetched",
	"cf.artifacts.repo.token.created",
	"cf.artifacts.repo.token.revoked",
] as const;

/** A published Artifacts event type. */
export type ArtifactsEventType = (typeof ARTIFACTS_EVENT_TYPES)[number];

/**
 * A subscription to an
 * [Artifacts event](https://developers.cloudflare.com/artifacts/guides/event-subscriptions/)
 * that starts an instance of the Workflow.
 */
export interface ArtifactsEventSubscription {
	/** The event type. */
	type: ArtifactsEventType;
	/** A filter that limits the subscription to matching repositories. */
	filter?: {
		/** The namespace of the repositories to match. */
		namespace?: string;
		/** The name of the repository to match. */
		repoName?: string;
	};
}
