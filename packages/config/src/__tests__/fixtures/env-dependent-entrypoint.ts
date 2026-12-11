// A Worker module whose exported types depend on the `Env` inferred from the
// config that references it, as with `new Hono<{ Bindings: Env }>().get(...)`.
import type { Env } from "../entrypoint-env-cycle.test-d";

declare function createHandler<TResult>(read: (env: Env) => TResult): {
	fetch(request: Request, env: Env): Response;
	read(env: Env): TResult;
};

export default createHandler((env) => env.MESSAGE);
