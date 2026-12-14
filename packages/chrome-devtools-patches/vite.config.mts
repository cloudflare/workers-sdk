import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [cloudflare()],
	publicDir: "devtools-frontend/out/Default/gen/front_end",
	server: { port: 8787 },
});
