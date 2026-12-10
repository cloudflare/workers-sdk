/* eslint-disable turbo/no-undeclared-env-vars -- this script reads CI environment variables */
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createDeploymentJournal } from "./deployment-journal.ts";
import { getGitHubReleaseContext } from "./github-release-api.ts";
import type { DeploymentJournal } from "./deployment-journal.ts";

/**
 * Deploy all packages that had updates but are not deployed to npm automatically by the changesets tooling.
 *
 * @param updatedPackages An array of all the packages that were updated by changesets.
 * @param deployablePackageNames A set of the names of packages that can be deployed by this script.
 * @param journal The persistent state used to keep release retries from redeploying older versions.
 * @returns Packages eligible for release and per-package deployment errors.
 */
export async function deployNonNpmPackages(
	updatedPackages: UpdatedPackage[],
	deployablePackageNames: Set<string>,
	journal: DeploymentJournal
) {
	let deployedPackageCount = 0;
	console.log("Checking for non-npm packages to deploy...");
	const deploymentErrors = new Map<string, string>();
	const releasePackages: ReleasePackage[] = [];
	for (const { name, version } of updatedPackages) {
		const pkg = { name, version };
		const label = `${pkg.name}@${pkg.version}`;
		if (deployablePackageNames.has(pkg.name)) {
			try {
				const deployment = await journal.prepare(pkg);
				if (deployment.state === "superseded") {
					console.warn(
						`Package "${label}": skipping deployment and release; a newer deployment was attempted.`
					);
					continue;
				}
				if (deployment.state === "deployed") {
					console.log(`Package "${label}": deployment already succeeded.`);
					releasePackages.push({
						...pkg,
						deploymentSha: deployment.sha,
						superseded: !deployment.latest,
					});
					continue;
				} else {
					console.log(`Package "${label}": deploying...`);
					deployPackage(pkg.name);
					await journal.complete(pkg);
					deployedPackageCount++;
				}
			} catch (error) {
				console.error(`::error::Failed to deploy "${label}": ${error}`);
				deploymentErrors.set(pkg.name, String(error));
				continue;
			}
		} else {
			console.log(
				`Package "${pkg.name}@${pkg.version}": already deployed via npm.`
			);
		}
		releasePackages.push(pkg);
	}
	if (deployedPackageCount === 0) {
		console.log("No non-npm packages to deploy.");
	} else {
		console.log(`Deployed ${deployedPackageCount} non-npm packages.`);
	}
	return { releasePackages, deploymentErrors };
}

/**
 * Get a list of all the packages that got bumped by changesets from the PUBLISHED_PACKAGES environment variable.
 */
export function getUpdatedPackages(): ReleasePackage[] {
	const packages = JSON.parse(process.env.PUBLISHED_PACKAGES ?? "[]");

	assert(
		Array.isArray(packages),
		`Expected PUBLISHED_PACKAGES to be an array but got ${typeof packages}.`
	);
	packages.forEach((p, i) => {
		assert(
			typeof p === "object" && p !== null,
			`Expected item ${i} in array to be an array but got ${typeof p}.`
		);
		assert(
			typeof p.name === "string",
			`Expected item ${i} to have a "name" property of type string but got ${p.name}.`
		);
		assert(
			typeof p.version === "string",
			`Expected item ${i} to have a "version" property of type string but got ${p.version}.`
		);
		assert(
			p.deploymentSha === undefined ||
				(typeof p.deploymentSha === "string" &&
					/^[a-f0-9]{40}$/.test(p.deploymentSha)),
			`Invalid deployment commit for ${p.name}`
		);
		assert(
			p.superseded === undefined || typeof p.superseded === "boolean",
			`Invalid superseded flag for ${p.name}`
		);
	});

	return packages;
}

/**
 * Look for all the packages (under the top-level "packages" directory of the monorepo)
 * that can be deployed using this script.
 *
 * This is determined by the package containing a package.json "workers-sdk": { "deploy": true }`
 */
export function findDeployablePackageNames(): Set<string> {
	const packagesDirectory = resolve(import.meta.dirname, "../../packages");
	const allPackageDirectories = readdirSync(packagesDirectory).map((p) =>
		resolve(packagesDirectory, p)
	);
	const allPackages: PackageJSON[] = [];
	for (const dir of allPackageDirectories) {
		try {
			allPackages.push(
				JSON.parse(readFileSync(resolve(dir, "package.json"), "utf-8"))
			);
		} catch {
			// Do nothing
		}
	}
	const deployablePackages = new Set<string>();
	for (const pkg of allPackages) {
		if (pkg["workers-sdk"]?.deploy) {
			assert(
				pkg.scripts?.deploy !== undefined,
				`Expected package "${pkg.name}" to have a deploy script`
			);
			deployablePackages.add(pkg.name);
		}
	}
	return deployablePackages;
}

/**
 * Try to run `pnpm deploy` on the given package in the monorepo.
 *
 * Throws when the command cannot be started or exits unsuccessfully.
 *
 * @param pkgName the package to deploy
 */
export function deployPackage(pkgName: string) {
	const env = { ...process.env };
	delete env.GITHUB_TOKEN;
	delete env.GITHUB_OUTPUT;
	const { error, status, signal } = spawnSync(
		"pnpm",
		["-F", pkgName, "run", "deploy"],
		{
			env,
			stdio: "inherit",
		}
	);
	if (error) {
		throw error;
	}
	if (signal) {
		throw new Error(`Deployment command terminated by ${signal}`);
	}
	if (status !== 0) {
		throw new Error(`Deployment command exited with status ${status}`);
	}
}

async function main() {
	const deployablePackageNames = findDeployablePackageNames();
	if (process.argv[2] === "check") {
		return;
	}
	const output = process.env.GITHUB_OUTPUT;
	assert(output, "Deployments require GITHUB_OUTPUT");
	const { releasePackages, deploymentErrors } = await deployNonNpmPackages(
		getUpdatedPackages(),
		deployablePackageNames,
		createDeploymentJournal(getGitHubReleaseContext())
	);
	appendFileSync(
		output,
		`status=${JSON.stringify(Object.fromEntries(deploymentErrors))}\nrelease-packages=${JSON.stringify(releasePackages)}\n`
	);
	if (deploymentErrors.size > 0) {
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	void main().catch((error: unknown) => {
		console.error(error);
		process.exitCode = 1;
	});
}

export type UpdatedPackage = { name: string; version: string };
export type ReleasePackage = UpdatedPackage & {
	deploymentSha?: string;
	superseded?: boolean;
};

export type PackageJSON = {
	name: string;
	private?: boolean;
	scripts?: Record<string, unknown>;
	"workers-sdk"?: {
		deploy?: boolean;
	};
};
