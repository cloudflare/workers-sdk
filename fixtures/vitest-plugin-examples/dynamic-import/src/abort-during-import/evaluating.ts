import { markEvaluationStarted } from "./evaluation";

markEvaluationStarted("evaluating");
// Keep evaluating for a while, so the importer can be aborted meanwhile
await scheduler.wait(250);

export const value = "evaluating";
