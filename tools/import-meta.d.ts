// The workspace pins `@types/node` to a release that predates `import.meta.main`,
// which Node.js supports from 22.18.0. Remove this once the pin moves past it.
interface ImportMeta {
	/** Whether this module is the entry point of the current process. */
	main: boolean;
}
