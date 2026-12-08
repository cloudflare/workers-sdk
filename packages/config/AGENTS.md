# `@cloudflare/config`

The schema is a public contract, consumed by the `cf` CLI, the Vite and Vitest plugins, Miniflare, the build output and deploy tooling, and third-party tools. A change to it is a design decision. If a requested change conflicts with a principle below, stop and raise the conflict rather than working around it.

## What belongs in the config

- Only runtime behavior (compatibility date and flags, bindings) and platform behavior (triggers, domains, placement, observability). Ask whether the field would still mean something if the project were deployed through the API with no local tooling.
- Not tool options and not build settings such as bundler options. Those belong to the tool. There is deliberately no assets directory field: the build tool owns where assets come from.
- Behavior that every tool needs for local development goes in a `dev` object on the binding or feature it affects, never at the top level or under a tool's name.
- Bindings connect the Worker to other products' resources. They do not configure those products. If a product seems to need per-Worker settings, raise it as a design question first.
- No logic for any one tool. Values that differ between tools come from the context object the consumer provides.
- No named environments, inheritance, or override rules. Branching is written in TypeScript with the context and `process.env`.

## Where a field goes

- `env` mirrors `env` in the Worker, `exports` mirrors its exports, and `triggers` mirrors its handlers.
- Settings for an export belong in the `exports` entry of the Worker that exports it, never in a binding. Do not design features that depend on a binding to the Worker's own exports.

## Naming

- `id` is globally unique across Cloudflare. `name` is unique within a namespace such as an account. `namespace` is a separate concept. Prefix them (`tunnelId`) only when the bare word would be ambiguous.
- Match the closest existing fields. Wrangler's names are a migration source, not a precedent.

## Types, helpers, and validation

- Every field has JSDoc. A `@default` tag documents the default each consumer applies; the schema never sets one.
- Model mutually exclusive options as unions, and check that the type error points at the offending property.
- Each new type gets a helper (`bindings`, `exports`, `triggers`) that builds a plain entry with no defaults or logic.
- Export every type that can appear in a user's inferred config type, or declaration emit fails for their project.
- Changes must not degrade inference of `env` or of export names. Cover type-level behavior with type tests as well as runtime tests.
- Constraints that types cannot express are enforced in the schema, with error messages that state the rule and name the fields involved.
- When a field is renamed, keep the old name as a deprecated field that accepts no value, with an error that names the replacement. Remove it in the next major release.
- The loader never loads or executes Worker code. Helpers do not resolve or validate, evaluation does not validate, and validation does no I/O.

## Wrangler and other consumers

- When a field has a Wrangler equivalent, update the conversion to Wrangler's format in the same change. Wrangler's naming appears only in the conversion.
- Check that Miniflare and the other consumers handle the change.
- Features whose shape is still settling go under `experimental`. `unsafe` is not a way to avoid designing a proper field.
