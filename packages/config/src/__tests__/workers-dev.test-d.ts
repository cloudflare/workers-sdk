import { defineWorker } from "../public";
import type { WorkersDevSettings } from "../public";

const base = { name: "worker", compatibilityDate: "2026-12-01" } as const;

defineWorker({ ...base, workersDev: true });
defineWorker({ ...base, workersDev: { email: true } });
defineWorker({ ...base, workersDev: { http: false, email: false } });
const settings: WorkersDevSettings = { http: true, email: true };
defineWorker({ ...base, workersDev: settings });

// Email on with the URL off can't be written. The error points at `email`.
void defineWorker({
	...base,
	workersDev: {
		http: false,
		// @ts-expect-error the workers.dev email address needs the workers.dev URL
		email: true,
	},
});

// A `http` that may be `false` needs `email` to be `false` or omitted.
declare const isProduction: boolean;
defineWorker({ ...base, workersDev: { http: isProduction } });
void defineWorker({
	...base,
	workersDev: {
		// @ts-expect-error `email` can't be `true` when `http` may be `false`
		http: isProduction,
		email: true,
	},
});
