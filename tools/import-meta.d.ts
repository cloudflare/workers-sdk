// The workspace pins `@types/node` to a release that predates `import.meta.main`,
// which Node.js supports from 22.18.0.
// TODO(@nurodev): Remove this once the `@types/node` pin moves past it.
interface ImportMeta {
	/** Whether this module is the entry point of the current process. */
	main: boolean;
}
