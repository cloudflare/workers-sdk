import express from "express";

const isTest = process.env.VITEST;

export async function createServer(root = process.cwd()) {
	const app = express();

	const vite = await (
		await import("vite")
	).createServer({
		root,
		// Vitest's own servers also use the mode "test", but this one must run the Worker.
		mode: isTest ? "test" : undefined,
		server: {
			middlewareMode: true,
		},
	});

	app.use(vite.middlewares);

	return { app, vite };
}

if (!isTest) {
	const { app } = await createServer();
	const port = 3000;
	app.listen(port, () => {
		console.log(`http://localhost:${port}`);
	});
}
