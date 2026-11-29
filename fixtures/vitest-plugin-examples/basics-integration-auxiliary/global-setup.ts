import childProcess from "node:child_process";
import path from "node:path";

// Global setup runs inside Node.js, not `workerd`
export default function () {
	const label = "Built basics-integration-auxiliary worker";
	console.time(label);
	childProcess.execSync("cf build", {
		cwd: path.join(__dirname, "auxiliary-worker"),
	});
	console.timeEnd(label);
}
