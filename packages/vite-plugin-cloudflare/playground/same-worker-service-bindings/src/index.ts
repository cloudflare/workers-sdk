import { RpcStub, RpcTarget, WorkerEntrypoint } from "cloudflare:workers";

interface Env {
	NAMED_ENTRYPOINT: Fetcher<NamedEntrypoint>;
	NESTED_ENTRYPOINT: Fetcher<NestedEntrypoint>;
	LEGACY: Fetcher;
}

export class NamedEntrypoint extends WorkerEntrypoint {
	multiply(a: number, b: number) {
		return a * b;
	}
}

class Calculator extends RpcTarget {
	get operations() {
		return { negate: (value: number) => -value };
	}
}

export class NestedEntrypoint extends WorkerEntrypoint<Env> {
	get calculator() {
		return new RpcStub(new Calculator());
	}

	get math() {
		return {
			double: (value: number) => value * 2,
			stub: this.calculator,
			binding: this.env.NAMED_ENTRYPOINT,
		};
	}
}

// Included to ensure that plain objects are also supported as Worker entrypoints
export const legacy = {
	fetch() {
		return new Response("Legacy Worker entrypoint");
	},
};

export default {
	async fetch(request, env) {
		const url = new URL(request.url);

		if (url.pathname === "/legacy") {
			return env.LEGACY.fetch(request);
		}

		if (url.pathname === "/rpc-nested") {
			const { calculator, math } = env.NESTED_ENTRYPOINT;
			const calculatorStub = await calculator;

			return Response.json({
				object: await math.double(4),
				stub: await math.stub.operations.negate(1),
				binding: await math.binding.multiply(2, 3),
				awaitedStub: await calculatorStub.operations.negate(2),
			});
		}

		const result = await env.NAMED_ENTRYPOINT.multiply(4, 5);
		return Response.json({ result });
	},
} satisfies ExportedHandler<Env>;
