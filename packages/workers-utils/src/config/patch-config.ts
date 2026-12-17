import { writeFileSync } from "node:fs";
import {
	applyEdits,
	findNodeAtLocation,
	format,
	modify,
	parseTree,
} from "jsonc-parser";
import * as TOML from "smol-toml";
import { parseJSONC, parseTOML, readFileSync } from "../parse";
import type { RawConfig } from "./config";
import type { JSONPath } from "jsonc-parser";

export const experimental_patchConfig = (
	configPath: string,
	/**
	 * if you want to add something new, e.g. a binding, you can just provide that {kv_namespace:[{binding:"KV"}]}
	 * and set isArrayInsertion = true
	 *
	 * if you want to edit or delete existing array elements, you have to provide the whole array
	 * e.g. {kv_namespace:[{binding:"KV", id:"new-id"}, {binding:"KV2", id:"untouched"}]}
	 * and set isArrayInsertion = false
	 */
	patch: RawConfig,
	isArrayInsertion: boolean = true
) => {
	let configString = readFileSync(configPath);

	if (configPath.endsWith("toml")) {
		// the TOML parser we use does not preserve comments
		if (configString.includes("#")) {
			throw new PatchConfigError(
				"cannot patch .toml config if comments are present"
			);
		} else {
			// for simplicity, use the JSONC editor to make all edits
			// toml -> js object -> json string -> edits -> js object -> toml
			configString = JSON.stringify(parseTOML(configString));
		}
	}

	const patchPaths: JSONPath[] = [];
	getJSONPath(patch, patchPaths, isArrayInsertion);
	for (const patchPath of patchPaths) {
		const value = patchPath.pop();
		// jsonc-parser can't add a property to a primitive (e.g. an object for `workers_dev` where
		// the file has a boolean), so replace the primitive with the patch's value at that location.
		const primitivePath = findPrimitiveAncestor(configString, patchPath);
		const edit = primitivePath
			? modify(configString, primitivePath, getAtPath(patch, primitivePath), {
					isArrayInsertion,
				})
			: modify(configString, patchPath, value, {
					isArrayInsertion,
				});
		configString = applyEdits(configString, edit);
	}
	const formatEdit = format(configString, undefined, {});
	configString = applyEdits(configString, formatEdit);

	if (configPath.endsWith(".toml")) {
		configString = TOML.stringify(parseJSONC(configString));
	}
	writeFileSync(configPath, configString);
	return configString;
};

/**
 *
 * Gets all the JSON paths for a given object by recursing through the object, recording the properties encountered.
 * e.g. {a : { b: "c", d: ["e", "f"]}} -> [["a", "b", "c"], ["a", "d", 0], ["a", "d", 1]]
 * The jsonc-parser library requires JSON paths for each edit.
 * Note the final 'path' segment is the value we want to insert,
 * so in the above example,["a", "b"] would be the path and we would insert "c"
 *
 * If isArrayInsertion = false, when we encounter an array, we use the item index as part of the path and continue
 * If isArrayInsertion = false, we stop recursing down and treat the whole array item as the final path segment/value.
 *
 */
const getJSONPath = (
	obj: RawConfig,
	allPaths: JSONPath[],
	isArrayInsertion: boolean,
	prevPath: JSONPath = []
) => {
	for (const [k, v] of Object.entries(obj)) {
		const currentPath = [...prevPath, k];
		if (Array.isArray(v)) {
			if (v.length === 0 && !isArrayInsertion) {
				allPaths.push([...currentPath, v as unknown as JSONPath[number]]);
			}
			v.forEach((x, i) => {
				if (isArrayInsertion) {
					// makes sure we insert new array items at the end
					allPaths.push([...currentPath, -1, x]);
				} else if (typeof x === "object" && x !== null) {
					getJSONPath(x, allPaths, isArrayInsertion, [...currentPath, i]);
				} else {
					allPaths.push([...currentPath, i, x]);
				}
			});
		} else if (typeof v === "object" && v !== null) {
			if (Object.keys(v).length === 0) {
				if (!isArrayInsertion) {
					allPaths.push([...currentPath, v]);
				}
			} else {
				getJSONPath(v, allPaths, isArrayInsertion, currentPath);
			}
		} else {
			allPaths.push([...currentPath, v]);
		}
	}
};

/**
 * Finds the first location above `path` that holds a primitive value in the config.
 *
 * @returns The location, or undefined when every existing ancestor is an object or an array.
 */
function findPrimitiveAncestor(
	configString: string,
	path: JSONPath
): JSONPath | undefined {
	const root = parseTree(configString);
	if (root === undefined) {
		return undefined;
	}
	for (let length = 1; length < path.length; length++) {
		const location = path.slice(0, length);
		const node = findNodeAtLocation(root, location);
		if (node === undefined) {
			return undefined;
		}
		if (node.type !== "object" && node.type !== "array") {
			return location;
		}
	}
	return undefined;
}

/** Gets the value at `path` in `obj`. */
function getAtPath(obj: unknown, path: JSONPath): unknown {
	return path.reduce<unknown>(
		(value, segment) =>
			value !== null && typeof value === "object"
				? (value as Record<string | number, unknown>)[segment]
				: undefined,
		obj
	);
}

/**
 * Custom error class for config patching errors
 */
export class PatchConfigError extends Error {}
