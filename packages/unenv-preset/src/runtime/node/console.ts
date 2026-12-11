import {
	_ignoreErrors,
	_stderr,
	_stderrErrorHandler,
	_stdout,
	_stdoutErrorHandler,
	_times,
	Console,
} from "unenv/node/console";
import type nodeConsole from "node:console";

export {
	Console,
	_ignoreErrors,
	_stderr,
	_stderrErrorHandler,
	_stdout,
	_stdoutErrorHandler,
	_times,
} from "unenv/node/console";

// Read the native global without triggering the bundler's injected console shim.
const workerdConsole = Reflect.get(globalThis, "console") as typeof nodeConsole;

// TODO: Ideally this list is not hardcoded but instead is generated when the preset is being generated in the `env()` call
//       This generation should use information from https://github.com/cloudflare/workerd/issues/2097
export const {
	assert,
	clear,
	// @ts-expect-error undocumented public API
	context,
	count,
	countReset,
	createTask,
	debug,
	dir,
	dirxml,
	error,
	group,
	groupCollapsed,
	groupEnd,
	info,
	log,
	profile,
	profileEnd,
	table,
	time,
	timeEnd,
	timeLog,
	timeStamp,
	trace,
	warn,
} = workerdConsole;

// polyfill missing globalThis.console API in workerd, while preserving its identity
Object.assign(workerdConsole, {
	Console,
	_ignoreErrors,
	_stderr,
	_stderrErrorHandler,
	_stdout,
	_stdoutErrorHandler,
	_times,
});

// export the monkey-patched console to satisfy the following node behavior:
// require('node:console') === globalThis.console // true
export default workerdConsole satisfies typeof nodeConsole;
