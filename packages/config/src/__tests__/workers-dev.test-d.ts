import { defineWorker } from "../public";

const base = { name: "worker", compatibilityDate: "2026-12-01" } as const;

defineWorker({ ...base, workersDev: true });
defineWorker({ ...base, workersDev: { email: true } });
defineWorker({ ...base, workersDev: { url: false, email: false } });
defineWorker({ ...base, workersDev: { url: true, email: true } });

// Email on with the URL off can't be written. The error points at `email`.
void defineWorker({
	...base,
	workersDev: {
		url: false,
		// @ts-expect-error the workers.dev email address needs the workers.dev URL
		email: true,
	},
});

// A `url` that may be `false` needs `email` to be `false` or omitted.
declare const isProduction: boolean;
defineWorker({ ...base, workersDev: { url: isProduction } });
void defineWorker({
	...base,
	workersDev: {
		// @ts-expect-error `email` can't be `true` when `url` may be `false`
		url: isProduction,
		email: true,
	},
});
