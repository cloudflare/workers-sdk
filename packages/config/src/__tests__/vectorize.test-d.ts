import { bindings, defineWorker } from "../public";
import type { InferEnv } from "../public";

const config = defineWorker({
	name: "search",
	compatibilityDate: "2026-09-23",
	env: {
		CURRENT: bindings.vectorizeV2({ name: "current-index" }),
		LEGACY: bindings.vectorize({ name: "legacy-index" }),
		RAW: { type: "vectorize", name: "raw-index" },
	},
});

declare const env: InferEnv<typeof config>;
const currentInfo: Promise<VectorizeIndexInfo> = env.CURRENT.describe();
const currentMutation: Promise<VectorizeAsyncMutation> = env.CURRENT.upsert([]);
const legacyInfo: Promise<VectorizeIndexDetails> = env.LEGACY.describe();
const legacyMutation: Promise<VectorizeVectorMutation> = env.LEGACY.upsert([]);
const rawInfo: Promise<VectorizeIndexDetails> = env.RAW.describe();
void [currentInfo, currentMutation, legacyInfo, legacyMutation, rawInfo];
