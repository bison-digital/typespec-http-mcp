# typespec-http-mcp

A TypeSpec emitter that generates an **MCP tool surface** from an HTTP service definition, and the
Zod validators it publishes.

The generated code dispatches into **the same handler object** a generated HTTP server calls, so one
implementation serves both surfaces and neither is written twice.

```yaml
# tspconfig.yaml
emit:
  - typespec-http-mcp
options:
  typespec-http-mcp:
    emitter-output-dir: "{project-root}/src/generated"
```

Install it as a **devDependency**: nothing it emits imports it.

```sh
pnpm add -D typespec-http-mcp @typespec/compiler @typespec/http @typespec/openapi
pnpm add @modelcontextprotocol/server zod
```

Install the three `@typespec` packages at one version, 1.18 or later: left to a package manager,
`@typespec/openapi` is installed at its newest, which needs the newest compiler.

## What it emits, and what you write

The generated file is **never edited, only called**. You own the `McpServer`, the transport and the
authentication in front of it:

```ts
import { McpServer, createMcpHandler, type AuthInfo } from "@modelcontextprotocol/server";
import { registerTools } from "./generated/mcp.gen.js";
import type { ToolDeps } from "./generated/mcp-runtime.gen.js";
import { handlers } from "./handlers.js"; // the same object your HTTP server gets

/**
 * The factory runs PER REQUEST and receives that request's verified identity, so `deps` is built
 * here rather than once at module scope. Built once, `permits` would close over no caller and every
 * client would see an identical tool list.
 */
const handler = createMcpHandler((context) => {
	const scopes = context.authInfo?.scopes ?? [];

	const deps: ToolDeps<AuthInfo> = {
		permits: (requirements) =>
			requirements.length === 0 ||
			requirements.some((requirement) =>
				Object.entries(requirement).every(([, needed]) =>
					needed.every((scope) => scopes.includes(scope)),
				),
			),
		context: (serverContext) => serverContext.http?.authInfo ?? null,
		noContext: () => ({ content: [{ type: "text", text: "Not authenticated." }], isError: true }),
	};

	const server = new McpServer({ name: "widgets", version: "1.0.0" });
	registerTools(server, () => handlers, deps);
	return server;
});

export default {
	fetch(request: Request): Promise<Response> {
		return handler.fetch(request);
	},
};
```

`createMcpHandler` returns an object with a `fetch` method -- **not a callable**. Calling the
returned value directly is the shape of Cloudflare's `agents` wrapper, not of this SDK, and gives
`TypeError: handler is not a function`.

## What a handler returns

A handler returns `{ status, body, headers }` for any response the document declares, failures
included:

```ts
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { Tools } from "./generated/mcp.gen.js";

export const handlers = {
	WidgetTools_read: (caller, input) => {
		const widget = widgets.get(input.widgetId);
		return widget === undefined
			? { status: 404, body: { resource: input.widgetId } }
			: { status: 200, body: widget };
	},
} satisfies Tools<AuthInfo>;
```

`caller` has the type `deps.context` returns, which `registerTools` infers; nothing declares it.
`satisfies` keeps each `status` a literal, which is what selects the response
it belongs to. **It is not an annotation**: annotating the object widens it, and the check that
refuses a handler for an operation the spec no longer declares stops working. Where the same object
also serves a generated HTTP server, write `satisfies Operations<Caller>` from that server's file
instead, because a tool set may be a subset of the operations.

What the model receives follows from the document:

- a 4xx or 5xx is a tool-execution error, `isError: true`, whose text is that status's own body;
- a JSON body is parsed against the schema its status publishes, and the parsed value is what is
  sent. A body that does not match throws `ResponseContractError`, and a status the operation does
  not declare throws `UndeclaredStatusError`;
- `structuredContent` carries the body when its schema is the tool's `outputSchema`;
- response headers are carried in `_meta["typespec-http-mcp/response-headers"]`, keyed by wire name.

## Long-running tools and MCP Tasks

Some tools finish long after the request that started them: an export, a reply a person has to give,
a job on a queue. A client that supports the
[MCP Tasks extension](https://github.com/modelcontextprotocol/ext-tasks) can take a task handle at
once and poll for the result.

**Which tools may do that is decided where you wire them, never in the spec.** The extension has no
per-tool declaration, and whether work outlives a request is a fact about where you run it, not
about the operation. Add a `tasks` policy to `deps`, and attach the runtime's `TasksExtension`,
over a store of yours, to the server:

```ts
import { registerTools, type ToolCall } from "./generated/mcp.gen.js";
import { TasksExtension, type ToolDeps } from "./generated/mcp-runtime.gen.js";

const tasks = new TasksExtension(store); // your TaskStore: a Durable Object, a Workflow, a table

// in the factory above
const deps: ToolDeps<AuthInfo, ToolCall> = {
	// permits, context and noContext, as above, and:
	tasks: {
		operations: ["exportCatalog"],
		create: (call, caller, serverContext) =>
			tasks.create(serverContext, { context: { call, caller: caller.clientId } }),
	},
};
const server = new McpServer({ name: "bookshop", version: "1.0.0" });
tasks.attach(server);
registerTools(server, () => handlers, deps);
```

The work behind a task runs the same handler through `runTool(handlers, call, caller)`, which
answers exactly what the tool would have, so a completed task holds the blocking call's result. A
client that did not declare the extension is answered inline, as before. See
[the guide](docs/guides.md#running-long-tools-as-mcp-tasks) and
[the reference](docs/reference.md#tasks).

## What is derived, and from what

Nothing is invented. Every field of a tool comes from something the document already states, or from
a published specification:

| tool field                    | derived from                                                                     |
| ----------------------------- | -------------------------------------------------------------------------------- |
| `name`                        | the operation id the document publishes                                          |
| `title`                       | `@summary`                                                                       |
| `description`                 | `@doc`                                                                           |
| `inputSchema`                 | the emitted Zod schema, **input** projection                                     |
| `outputSchema`                | the body every 2xx and 3xx status shares, unless the tool may answer with a task |
| `annotations.title`           | `@summary`, as `title`                                                           |
| `annotations.readOnlyHint`    | the method's safety, per IANA's HTTP Method Registry                             |
| `annotations.idempotentHint`  | the method's idempotence, same source                                            |
| `annotations.destructiveHint` | `true` for DELETE; otherwise what the operation states in `x-mcp-annotations`    |
| `annotations.openWorldHint`   | what the operation states in `x-mcp-annotations`                                 |
| which operations are tools    | `@tag`, which `@typespec/openapi3` publishes                                     |

There are **no decorators**. A decorator would let a spec state something the OpenAPI document
cannot publish, so the emitted surface would enforce a rule no reader of the contract can see.

What a method can't tell, whether a write only adds and whether a tool reaches beyond the service,
an operation states in an OpenAPI extension, which the document publishes beside it:

```tsp
@put
@summary("Shelve a book")
@extension("x-mcp-annotations", #{ destructiveHint: false, openWorldHint: false })
op shelveBook(@body book: Book): Book;
```

It may state `destructiveHint` and `openWorldHint`, each `true` or `false`, and nothing else:
`readOnlyHint` and `idempotentHint` stay the method's, and a DELETE stays destructive
([`invalid-tool-annotations`](docs/reference.md#invalid-tool-annotations)).

## Documentation

- [`docs/reference.md`](docs/reference.md) -- every option and every diagnostic.
- [`docs/architecture.md`](docs/architecture.md) -- what each module owns, and the boundaries that are enforced.
- [`docs/oracles.md`](docs/oracles.md) -- what each emitted artefact is compared against.
- [`docs/guides.md`](docs/guides.md) -- wiring it up, serving both surfaces, and testing one.
- [`docs/releasing.md`](docs/releasing.md) -- the local-registry rehearsal and the proof this package passed.
- [`docs/measurements.md`](docs/measurements.md) -- the probes the design rests on.

## Licence

MIT.
