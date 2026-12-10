declare module "*.bin" {
	const arrayBuffer: ArrayBuffer;
	export default arrayBuffer;
}

declare namespace Cloudflare {
	interface GlobalProps {
		mainModule: typeof import("../src/worker");
	}
}
