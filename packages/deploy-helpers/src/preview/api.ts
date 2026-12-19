import { FormData } from "undici";
import { fetchResult } from "../shared/context";
import type {
	CfWorkerInit,
	CfPlacement,
	CfUserLimits,
	Json,
} from "@cloudflare/workers-utils";
import type {
	CacheOptions,
	Config,
	Observability,
} from "@cloudflare/workers-utils/config";

export interface Binding {
	type: string;
	text?: string;
	json?: Json;
	namespace_id?: string;
	workflow_name?: string;
	destination_address?: string;
	allowed_destination_addresses?: string[];
	allowed_sender_addresses?: string[];
	queue_name?: string;
	delivery_delay?: number;
	database_id?: string;
	database_name?: string;
	bucket_name?: string;
	jurisdiction?: string;
	index_name?: string;
	instance_name?: string;
	id?: string;
	service?: string;
	environment?: string;
	// Props supplied to a Worker service binding.
	props?: Record<string, unknown>;
	cross_account_grant?: string;
	dataset?: string;
	namespace?: string;
	outbound?: {
		worker: {
			service: string;
			environment?: string;
		};
		params?: Array<{ name: string }>;
	};
	certificate_id?: string;
	pipeline?: string;
	stream?: string;
	store_id?: string;
	secret_name?: string;
	simple?: {
		limit: number;
		period: 10 | 60;
	};
	scope?: "global";
	service_id?: string;
	tunnel_id?: string;
	network_id?: string;
	audience?: string;
	alg?: string;
	// A federated_credential binding's provider and its fields.
	provider?: string;
	role_arn?: string;
	region?: string;
	workload_identity_provider?: string;
	service_account?: string;
	scopes?: string[];
	subject?: string;
	target_url?: string;
	organization_id?: string;
	federation_rule_id?: string;
	service_account_id?: string;
	workspace_id?: string;
	identity_provider_id?: string;
	tenant_id?: string;
	client_id?: string;
	destination?: string;
	staging?: boolean;
	enable_timer?: boolean;
	app_id?: string;
	entrypoint?: string;
	class_name?: string;
	script_name?: string;
}

export type EnvBindings = Record<string, Binding>;

export interface PreviewResource {
	id: string;
	name: string;
	slug: string;
	urls?: string[];
	tags?: string[];
	observability?: Observability;
	logpush?: boolean;
	tail_consumers?: Array<{ name: string }>;
	created_on: string;
	updated_on: string;
}

export interface DeploymentResource {
	id: string;
	preview_id: string;
	preview_name: string;
	migration_tag?: string;
	urls?: string[];
	compatibility_date?: string;
	compatibility_flags?: string[];
	limits?: CfUserLimits;
	placement?: CfPlacement;
	cache?: CacheOptions;
	annotations?: {
		"workers/commit_sha"?: string;
		"workers/message"?: string;
		"workers/pull_request_number"?: string;
		"workers/pull_request_title"?: string;
		"workers/pull_request_url"?: string;
		"workers/repository_url"?: string;
		"workers/tag"?: string;
	};
	env?: EnvBindings;
	created_on: string;
}

export type PreviewDeploymentModule = {
	name: string;
	content_type: string;
	content: string | Uint8Array;
};

export type CreatePreviewDeploymentRequestParams = {
	main_module?: string;
	modules?: PreviewDeploymentModule[];
	assets?: {
		jwt: string;
		config: {
			html_handling?: string;
			not_found_handling?: string;
			base_path?: string;
			run_worker_first?: string[] | boolean;
		};
	};
	compatibility_date?: string;
	compatibility_flags?: string[];
	exports?: CfWorkerInit["exports"];
	annotations?: {
		"workers/commit_sha"?: string;
		"workers/message"?: string;
		"workers/pull_request_number"?: string;
		"workers/pull_request_title"?: string;
		"workers/pull_request_url"?: string;
		"workers/repository_url"?: string;
		"workers/tag"?: string;
	};
	migrations?: CfWorkerInit["migrations"];
	limits?: CfUserLimits;
	placement?: CfPlacement | null;
	cache?: CacheOptions;
	env?: EnvBindings;
	containers?: Array<{ class_name: string }>;
};

export type CreatePreviewRequestParams = {
	name: string;
	observability?: Observability;
	logpush?: boolean;
	tail_consumers?: Array<{ name: string }>;
};

export type UpdatePreviewRequestParams = Omit<
	CreatePreviewRequestParams,
	"name"
>;

export type PreviewRequestOptions = {
	ignoreBaseConfig?: boolean;
};

export type PreviewBaseConfig = {
	observability?: Observability;
	logpush?: boolean;
	limits?: CfUserLimits;
	placement?: CfPlacement;
	cache?: CacheOptions;
	tail_consumers?: Array<{ name: string }>;
	env?: EnvBindings;
};

export type PreviewBaseConfigPatch = Partial<Omit<PreviewBaseConfig, "env">> & {
	env?: Record<string, Binding | null>;
};

type WorkerPreviewBaseConfigResource = {
	previews_base_config?: PreviewBaseConfig;
};

/** Create an undeployed Worker that can own Preview resources. */
export async function createPreviewParentWorker(
	config: Config,
	accountId: string,
	workerName: string,
	workersDevEnabled: boolean,
	previewsEnabled: boolean
): Promise<void> {
	await fetchResult(config, `/accounts/${accountId}/workers/workers`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			name: workerName,
			subdomain: {
				enabled: workersDevEnabled,
				previews_enabled: previewsEnabled,
			},
		}),
	});
}

export async function getPreview(
	config: Config,
	accountId: string,
	workerName: string,
	previewIdentifier: string
): Promise<PreviewResource> {
	return fetchResult<PreviewResource>(
		config,
		`/accounts/${accountId}/workers/workers/${workerName}/previews/${encodeURIComponent(
			previewIdentifier
		)}`
	);
}

export async function createPreview(
	config: Config,
	accountId: string,
	workerName: string,
	request: CreatePreviewRequestParams,
	options?: PreviewRequestOptions
): Promise<PreviewResource> {
	const queryParams = options?.ignoreBaseConfig
		? new URLSearchParams({ ignore_base_config: "true" })
		: undefined;

	return fetchResult<PreviewResource>(
		config,
		`/accounts/${accountId}/workers/workers/${workerName}/previews`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(request),
		},
		queryParams
	);
}

export async function editPreview(
	config: Config,
	accountId: string,
	workerName: string,
	previewIdentifier: string,
	request: UpdatePreviewRequestParams
): Promise<PreviewResource> {
	return fetchResult<PreviewResource>(
		config,
		`/accounts/${accountId}/workers/workers/${workerName}/previews/${encodeURIComponent(
			previewIdentifier
		)}`,
		{
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(request),
		}
	);
}

export async function deletePreview(
	config: Config,
	accountId: string,
	workerName: string,
	previewIdentifier: string
): Promise<void> {
	await fetchResult(
		config,
		`/accounts/${accountId}/workers/workers/${workerName}/previews/${encodeURIComponent(
			previewIdentifier
		)}`,
		{
			method: "DELETE",
		}
	);
}

export async function getPreviewDeployment(
	config: Config,
	accountId: string,
	workerName: string,
	previewIdentifier: string,
	deploymentIdentifier = "latest"
): Promise<DeploymentResource> {
	return fetchResult<DeploymentResource>(
		config,
		`/accounts/${accountId}/workers/workers/${workerName}/previews/${encodeURIComponent(
			previewIdentifier
		)}/deployments/${encodeURIComponent(deploymentIdentifier)}`
	);
}

/**
 * Encode preview deployment metadata and raw module files as multipart form data.
 */
export function createPreviewDeploymentForm(
	request: Partial<CreatePreviewDeploymentRequestParams>
): FormData {
	const { modules, ...metadata } = request;
	const formData = new FormData();
	formData.set("metadata", JSON.stringify(metadata));

	for (const module of modules ?? []) {
		formData.append(
			"files",
			new File([module.content], module.name, { type: module.content_type })
		);
	}

	return formData;
}

export async function createPreviewDeployment(
	config: Config,
	accountId: string,
	workerName: string,
	previewIdentifier: string,
	request: Partial<CreatePreviewDeploymentRequestParams>
): Promise<DeploymentResource> {
	return fetchResult<DeploymentResource>(
		config,
		`/accounts/${accountId}/workers/workers/${workerName}/previews/${encodeURIComponent(
			previewIdentifier
		)}/deployments`,
		{
			method: "POST",
			// Let undici set Content-Type with the generated multipart boundary.
			body: createPreviewDeploymentForm(request),
		}
	);
}

export async function patchPreviewDeployment(
	config: Config,
	accountId: string,
	workerName: string,
	previewIdentifier: string,
	env: Record<string, Binding | null>,
	annotations?: {
		"workers/message"?: string;
		"workers/tag"?: string;
	},
	deploymentIdentifier = "latest"
): Promise<DeploymentResource> {
	return fetchResult<DeploymentResource>(
		config,
		`/accounts/${accountId}/workers/workers/${workerName}/previews/${encodeURIComponent(
			previewIdentifier
		)}/deployments/${encodeURIComponent(deploymentIdentifier)}`,
		{
			method: "PATCH",
			headers: { "Content-Type": "application/merge-patch+json" },
			body: JSON.stringify({ env, annotations }),
		}
	);
}

export async function getPreviewBaseConfig(
	config: Config,
	accountId: string,
	workerName: string
): Promise<PreviewBaseConfig> {
	const worker = await fetchResult<WorkerPreviewBaseConfigResource>(
		config,
		`/accounts/${accountId}/workers/workers/${workerName}`
	);
	return worker.previews_base_config ?? {};
}

export async function patchPreviewBaseConfig(
	config: Config,
	accountId: string,
	workerName: string,
	previewBaseConfig: PreviewBaseConfigPatch
): Promise<PreviewBaseConfig> {
	const worker = await fetchResult<WorkerPreviewBaseConfigResource>(
		config,
		`/accounts/${accountId}/workers/workers/${workerName}`,
		{
			method: "PATCH",
			headers: { "Content-Type": "application/merge-patch+json" },
			body: JSON.stringify({ previews_base_config: previewBaseConfig }),
		}
	);

	return worker.previews_base_config ?? {};
}
