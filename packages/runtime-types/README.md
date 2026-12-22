# `@cloudflare/runtime-types`

Utilities for generating Cloudflare Workers runtime types from compatibility dates and flags.

Importing this package and using its header helpers does not load Miniflare or
resolve the workerd binary. `generateRuntimeTypes()` and `appendRuntimeTypes()`
load workerd when called to check the runtime version, and load Miniflare only
when types need to be generated.
This lets tools share the package with commands that do not need a local runtime.
