# Reference

Every option this emitter accepts and every diagnostic it can raise.
`test/documentation.test.ts` grades this file against `$lib` in both directions, so an option or a
diagnostic that exists and is not here fails the suite, and so does one written here that does not
exist.

## Options

This emitter runs the whole of `typespec-http-zod`, so **every option that library accepts also
reaches it**, derived from its published schema rather than restated. Those are documented in that
package; they are listed here because this file is graded as a class.

| option                       | default | what it does                                                                           |
| ---------------------------- | ------- | -------------------------------------------------------------------------------------- |
| `contracts-output-dir`       | unset   | Forwarded to the library.                                                              |
| `contracts-package`          | unset   | Forwarded to the library.                                                              |
| `seal-object-schemas`        | `false` | Forwarded to the library. **It also decides the tool surface**: see _Openness_ below.  |
| `compile-schemas`            | unset   | Forwarded to the library.                                                              |
| `key-vocabularies`           | unset   | Forwarded to the library.                                                              |
| `runtime-module`             | refused | Refused with `runtime-module-removed`. `mcp-runtime.gen.ts` is always emitted.         |
| `regenerate-hint`            | unset   | The command named in the generated banner.                                             |
| `services`                   | unset   | Per-service overrides. Every option above may be set per service, plus the four below. |
| `tool-tags`                  | unset   | Tags that mark an operation as a tool. **Unset means every operation is one.**         |
| `exclude-tags`               | `[]`    | Tags that exclude an operation, even when `tool-tags` selected it.                     |
| `tool-prefix`                | unset   | Prepended to every tool name, verbatim.                                                |
| `services.<name>.emit-tools` | `true`  | Set `false` for a service that is in the program only for its types.                   |

### `tool-tags`, and why the default is "everything"

An operation is a tool when `getAllTags` reports a tag in `tool-tags`. **Union, not intersection**:
OpenAPI tags are a flat set with no AND semantics, so "carries any of these" is the only reading the
published document supports.

Tags are read with `getAllTags`, so a `@tag` on an **interface** or on the **service namespace**
reaches the operations inside it. That is the point -- tagging an interface is how a group of
operations is marked -- but note the consequence: a `@tag` on the service namespace selects
everything, so a tag used for grouping and a tag used for selection should not be the same word.

The default is every operation rather than a magic tag name, because a magic name is a rule an author
cannot see in the document and cannot discover, and it makes a correctly configured emitter produce
nothing at all.

### `runtime-module`

**Refused with `runtime-module-removed`, an error.** It used to replace `mcp-runtime.gen.ts` with an
application's own module, which made the application own a copy of arm selection and the tool-result
rules. The option is still in the schema so that setting it reports what to do instead, rather than
"must NOT have additional properties". The generated file always imports `./mcp-runtime.gen.js`. See
[Upgrading](guides.md#upgrading).

The runtime is `mcp-runtime.gen.ts`, **not** `runtime.gen.ts`. If you also emit a server from the
same spec into the same directory, the two emitters would otherwise both claim `runtime.gen.ts`.
`emitFile` has no duplicate-path detection, so that is a silent last-writer-wins decided by the order
of `emit:` in `tspconfig.yaml`. With distinct runtime filenames the only file the two can contest is
`schemas.gen.ts`, which imports no runtime and is byte-identical under identical options.

## What a tool takes

A tool's arguments are one object: the operation's path, query, header and cookie parameters, and
its body. The handler is given the same input the sibling server's handler is given.

- **A model body is merged with the parameters.** A body the merge cannot express (a union, an
  array, a scalar or an enum, an optional body, or a model sending a key a parameter also has) is
  one argument under its parameter's name. A merged model whose properties a tool cannot publish as
  arguments, one with a `@discriminator` or one extending a typed `Record`, is refused:
  `non-object-body`.
- **An optional body may be left out.** Its argument is `.exactOptional()`, so a call without it
  reaches the handler with no `body` key, which is what `body?:` in the handler's input states.
- **On a route several operations share, `accept` is not an argument.** It selects which operation
  answers, so each tool hands its handler its own operation's literal, as the server does. A
  caller's own `accept` argument cannot replace it.

## What a tool answers

A handler returns `{ status, body, headers }` for a response the document declares, and the
generated callback hands it to `toolResult`:

| the result                                               | the tool result                                                                                      |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| a status no declared response governs                    | throws `UndeclaredStatusError`                                                                       |
| a media type the status does not offer                   | throws `UndeclaredStatusError`; a range such as `image/*` admits its types                           |
| a JSON body its status's schema refuses                  | throws `ResponseContractError`, with Zod's issues                                                    |
| a JSON body its status's schema accepts                  | the PARSED body, as a `text` block of JSON                                                           |
| a string body under a media type that is not JSON        | parsed against its schema, and the parsed string as a `text` block                                   |
| bytes under an `image/*` media type                      | an `image` block: `{ type: "image", data: <base64>, mimeType }`                                      |
| bytes under an `audio/*` media type                      | an `audio` block: `{ type: "audio", data: <base64>, mimeType }`                                      |
| bytes under any other media type, a file's JSON included | an embedded resource: `{ type: "resource", resource: { uri, mimeType, blob: <base64> } }`            |
| a model under a textual media type that is not JSON      | the text the handler supplied, unvalidated; anything but a string throws                             |
| a model under a media type that is neither JSON nor text | its bytes, unvalidated, answered as bytes are above                                                  |
| a response with no body                                  | `content: []`                                                                                        |
| a 4xx or 5xx status                                      | `isError: true`                                                                                      |
| a body whose schema is the `outputSchema`                | the parsed body as `structuredContent` too                                                           |
| a 2xx or 3xx through another arm, with an `outputSchema` | checked against the `outputSchema`: `structuredContent` if it passes, `ResponseContractError` if not |
| declared response headers                                | `_meta["typespec-http-mcp/response-headers"]`, keyed by wire name                                    |

A binary body may be a `Uint8Array`, an `ArrayBuffer` or a `ByteStream`: any stream of `Uint8Array`
chunks, which is how the framework-free contract types (`requests.gen.ts`) state one, and which every
platform `ReadableStream` satisfies. A stream is read to its end through its reader, because a tool
result is one message, and a chunk that is not a `Uint8Array` throws `ResponseContractError`.
`mimeType` is the media type served: the handler's
`contentType` where the status offers several or a range, otherwise the one it offers.

The runtime cannot tell a string, bytes and a serialised model apart from an arm, so the generated
call passes `bodies` beside the arms, keyed by status and by media type, only where a body is text or
bytes: `{ arms: pictureResponses, outputSchema: undefined, bodies: { "200": { "image/png": "binary" } } }`.
By media type as well as status, because one status may offer a model as XML, the text a handler
writes, and as `application/octet-stream`, its bytes.

**An embedded resource's `uri` is `resource://tool-response/<operationId>`, which nothing resolves.**
The specification requires the `uri`, and lets a tool embed a resource "using a suitable URI scheme",
a custom one allowed where it follows RFC 3986; it does not ask that `resources/read` answer it. The
bytes are one call's answer, so the server lists and reads no resources and declares no `resources`
capability, which the specification asks for with a SHOULD. Stainless's MCP servers name such a body
`resource://tool-response`; this names the operation as well.

A thrown error reaches the SDK, which answers the call as a tool-execution error carrying its message.

**`outputSchema` is the body of the lowest exact 2xx or 3xx status, published only where every 2xx
and 3xx response the operation declares answers with that same body, as JSON.** The SDK refuses a
result that is not an error and carries no `structuredContent` once a tool declares an
`outputSchema`: the server answers "Output validation error", and `@modelcontextprotocol/client`
throws. An operation answering `201` with one body and `200` with another, or `204` with none,
therefore publishes no `outputSchema`, and every one of its successes reaches the caller as text.

A `default` response is not a success the document names, so it does not stop the common
`Widget | Problem` shape publishing its schema. It does govern the 2xx and 3xx statuses nobody
listed, so a success answered through it must meet the published schema as well as its own: the
handler's body is checked against the `outputSchema`, and a body that fails is a
`ResponseContractError` naming the operation rather than the SDK's "no structured content".

## What cannot be a tool

An operation is refused, and left out of `Tools` and `TOOL_NAMES`, when the document declares
something a tool call cannot carry. The operation is still in the sibling server's `Operations`, so
one handler object serves both: `registerTools` accepts a handler for any operation the document
declares.

| the document declares                                     | refusal                |
| --------------------------------------------------------- | ---------------------- |
| a raw or multipart request body                           | `binary-tool-input`    |
| only request media types that are not JSON                | `non-json-request`     |
| a request body with no properties to merge into arguments | `non-object-body`      |
| a streamed response: server-sent events, JSONL            | `streamed-tool-output` |

## Openness: what a tool advertises about unknown arguments

A tool's `inputSchema` is published from the **input** projection of the emitted Zod schema. That is
deliberate and it is what makes a property with a spec default optional to a caller and guaranteed to
a handler.

By default the emitted objects are open, so `inputSchema` carries no `additionalProperties` and an
unknown argument is **silently stripped** rather than refused. This emitter does not tighten it,
because the validator does not reject unknown keys either, and publishing a rule nothing enforces
would make the tool surface disagree with the validator behind it.

**Set `seal-object-schemas: true` if you want unknown arguments refused.** It seals the OpenAPI
document, the validator and the tool schema together, so all three say the same thing. Measured:
`z.strictObject` carries `additionalProperties: false` on the input projection as well as the output
one, so the option does reach the tool surface.

An operation with no parameters publishes `{"type":"object","additionalProperties":false}`, which is
what the MCP specification recommends. That mirrors the handler's own declared input, which is
`Record<string, never>` for a parameterless operation and open otherwise.

## Argument validation is the SDK's, and so is its error envelope

The MCP SDK validates `params.arguments` against `inputSchema` **before** the tool callback runs, so
this emitter mounts no validation of its own.

**A validation failure therefore does not wear your envelope.** Measured against
`@modelcontextprotocol/server@2.0.0`: an argument of the wrong type produces HTTP 200 with
`isError: true` and the SDK's own message, and the callback never runs -- it is _not_ a JSON-RPC
`-32602` protocol error. Every declared 4xx your handler returns carries that status's own body, as
the document declares it; a bad argument carries the SDK's message instead. That asymmetry is stated
here rather than left to be discovered.

## Tasks

A tool may answer with an [MCP task](https://github.com/modelcontextprotocol/ext-tasks) when
`deps.tasks` lists its operation. The rules, in the order a call meets them:

- **Only a request that declared the extension can get a task.** Its
  `io.modelcontextprotocol/clientCapabilities` must name `io.modelcontextprotocol/tasks`, on that
  request, whatever an earlier one declared. Any other request is answered inline, and the policy is
  not consulted.
- **`deps.tasks.decide(call, caller, context)`** then chooses `"task"` or `"inline"`. Absent, it is
  `"task"`.
- **`deps.tasks.create(call, caller, context)`** answers the call. It is the application's, and
  normally returns `TasksExtension.create(context, { context: ... })`. A failing `create` answers
  the tool error McpServer makes of it.
- **`registerTools` throws when `operations` is not empty and no `TasksExtension` is attached** to
  the server: a task it created would be one the server does not advertise and nobody could poll.
- **A listed tool publishes no `outputSchema`**, on every request: the SDK turns a task from a tool
  that publishes one into a tool error. Its results carry the body as text. `operations` is read when
  `registerTools` runs, as `permits` is.

`runTool(handlers, call, caller)` runs a call through its handler and the tool's declared responses
with `outputSchema` withheld, and answers what the blocking call of a listed tool answers. It throws only for a call the service can no longer run, one naming an operation it has no tool for or whose stored input the tool's argument schema no longer accepts: a fault below the tool that a store settles as `failed`, and the handler is not called. Otherwise a thrown error, an undeclared status and a body that breaks its schema
answer
`{ content: [{ type: "text", text: message }], isError: true }`, the result McpServer gives the
blocking call. Every answer carries `resultType: "complete"`, as the blocking answer does on the
wire: a completed task's result reaches the client inside `tasks/get`, where nothing adds it. The extension requires such a task to complete, not fail.

`TasksExtension` serves the capability and `tasks/get`, `tasks/update` and `tasks/cancel`:

| request                                                    | answer                                |
| ---------------------------------------------------------- | ------------------------------------- |
| from a client that did not declare the extension           | `-32021`, naming it as required       |
| on `2025-11-25`, where these names meant other methods     | `-32601`                              |
| for a task the store does not find, or another principal's | `-32602` "Task not found", alike      |
| `tasks/update` with an entry that is not a bare result     | `-32602`                              |
| otherwise                                                  | the task, or an empty acknowledgement |

A task is bound to the principal of the request that created it: the OAuth client id, with the
token subject when the verifier puts one at `authInfo.extra.sub`, or what the `principal` option
returns. With no authentication there is no principal, and a task's id is its only credential.

The store's contract, which the extension relies on and cannot check:

- `create` resolves only once a following `get` finds the task.
- Task ids are unguessable.
- `get`, `update` and `cancel` answer `undefined` or `false` for another principal's task.
- `cancel` succeeds on a finished task.

The declarations have the shape of the MCP SDK's own Tasks extension, which no release carries yet,
so a store written for one serves the other.

## Diagnostics

**Every diagnostic about the document is a warning, never errors.** A TypeSpec `error` sets `program.hasError()`
and `@typespec/openapi3` then writes nothing, so an error here would cost you the whole document over
one operation this emitter happens not to be able to express. The one error is about configuration,
`runtime-module-removed`, where a warning would let a setting be silently ignored.

Every one is targeted at the operation the library collected the route from, by its **operation
id**, never by name or by verb and path: a name never matches an operation declared inside an
`interface`, and every member of a `@sharedRoute` has the same verb and path.

### `no-tools-selected`

The tag configuration matched no operation in a service. The message names the tags you configured
**and the tags the service actually declares**, because that is the cheap half of the fix.

Remedy: adjust `tool-tags` or `exclude-tags`, or remove them to select every operation.

### `unrepresentable-tool-name`

The tool name is outside MCP's rule: 1 to 128 characters of `A-Z`, `a-z`, `0-9`, `_`, `-` or `.`.

**Refused, never rewritten.** An operation id is a fact the document publishes; a generated second
spelling of it is a name no reader of the document can predict. TypeSpec permits characters MCP does
not -- `$` arrives through a template instantiation -- so this fires for real specs.

Remedy: name the operation with `@operationId("...")`, or shorten `tool-prefix`.

### `shared-output-dir`

Another emitter in the same program writes to the same `emitter-output-dir` as this one, with
different library options.

Both emitters run `typespec-http-zod`, so both write `schemas.gen.ts`. `emitFile` has no
duplicate-path detection, so that is a silent last-writer-wins and **the order of `emit:` in
`tspconfig.yaml` decides the winner.** Measured on the published packages with divergent
`seal-object-schemas`: one order produced 19 unsealed objects, the other 11 unsealed and 8 sealed --
exit 0 and no diagnostic either time.

Fires **only when the resolved library options differ**. Sharing one directory with matching options
is silent, and is the arrangement worth having: it is what makes one set of validators serve both
surfaces.

The other emitter is counted as running the library when the option schema it publishes accepts
every one of the library's options, whatever it was configured with. An emitter left on its defaults
beside one that sets `compile-schemas` is the case that matters most, and it sets none of them.

With nothing configured this cannot happen at all -- each emitter defaults to a directory named
after itself.

Remedy: give each emitter its own `emitter-output-dir`, or set the same `seal-object-schemas`,
`compile-schemas`, `contracts-package`, `contracts-output-dir`, `key-vocabularies` and
`regenerate-hint` on both.

### `shared-input-key`

Two inputs of the operation would arrive as one tool argument: `@header("x")` beside `@query("x")`,
two `@query("x")`, a `@path id` beside a `@header("id")`, a parameter named as the body is. A tool's
arguments are the parameter groups spread into one object, as a server's handler input is, so the
later group's schema replaced the earlier and the handler was handed one value for two declarations.

**Refused, as `typespec-hono` declines to mount it.** `typespec-http-zod` names the pair in
`EmittedRoute.sharedInputKeys` and reports it as its own `shared-input-key`; this is the tool surface
declining the operation, counted like every other refusal.

Remedy: give one of the two a different name, or exclude the operation with `exclude-tags`.

### `binary-tool-input`

The request body is raw bytes, a stream, or `multipart/form-data`. A tool's arguments are JSON.

**Refused rather than approximated.** Base64-ing a body into a string argument would publish a
contract no reader of the document could predict, and would push a whole upload through a model's
context window.

Remedy: exclude the operation with `exclude-tags`, or declare a JSON-bodied operation for the tool
surface.

### `streamed-tool-output`

A response is a stream, `SSEStream<...>` or `JsonlStream<...>`. A tool call answers with one message,
and a stream is unbounded and arrives over time.

**Refused rather than approximated.** Buffering it waits on a stream that may never end, and
answering its first event would publish a contract no reader of the document could predict.

Remedy: exclude the operation with `exclude-tags`, or declare an operation that answers once for the
tool surface.

### `unvalidated-response-media-type`

A response declares a model under a media type that is not JSON, most commonly `application/xml`. No
serialisation derives from the schema, so the handler returns that body as a string and the tool
answers it as a `text` block without validating it. Every other response on the operation is
validated as usual.

**A warning, not a refusal**: the text is a tool result, only an unchecked one. The same code, with
the same trigger, as `typespec-hono` raises for the same response.

Remedy: declare a JSON media type, or a string body, to have it checked.

### `non-object-body`

The request body is a model the library merges into the parameters, but whose properties are not a
fixed set a tool can publish as arguments: a model with a `@discriminator`, whose properties depend
on which variant is sent, or one extending a typed `Record`, whose keys are open.

A tool takes **one object**, and its `inputSchema` has to name every argument. A body the library
names is nested under its parameter's name rather than merged, and is never refused: a scalar, an
enum, a union, an array, an optional body, an indexed model, and a model sending a key a parameter
also has are all ordinary arguments.

Remedy: wrap it in a model with a named property, or exclude the operation with `exclude-tags`.

### `non-json-request`

Every declared request media type is one a tool cannot send. Fires only where **no** JSON media type
is declared beside them -- where one is, the tool sends JSON and the others are simply unreachable
from MCP, which is not a defect.

Remedy: declare `application/json` alongside them.

### `headers-only-success`

A 2xx or 3xx response, exact or ranged, carries headers and no body, so the tool answers that status
with nothing a model can read: response headers are carried in `_meta`, which a model does not see.

**Not a refusal** -- the tool is still emitted, because the operation is callable and its effect may
be the point.

Remedy: declare the value in the response body.

### `tool-without-description`

A selected operation has neither `@doc` nor `@summary`. A model chooses tools by their description.

Fires only for operations that became tools: an opinion about an operation that is not a tool is not
this emitter's business.

Remedy: add a doc comment, or `@summary`.

### `invalid-tool-annotations`

An operation's `x-mcp-annotations` can't be read as tool hints: it isn't an object, it holds a key
other than `destructiveHint` and `openWorldHint`, a value isn't `true` or `false`, it states
`readOnlyHint` or `idempotentHint`, which the method states (RFC 9110), it states
`destructiveHint` for a GET or HEAD, which MCP reads only for a tool that isn't read-only, or it
states `destructiveHint: false` for a DELETE, which removes what it targets and so never only adds. The tool
keeps the hints its method gives, so the MCP defaults stand where the stated ones would have.

Remedy: state only `destructiveHint` and `openWorldHint`, each `true` or `false`, and change the
method if it is the read-only or idempotent hint that is wrong.

### `runtime-module-removed`

`runtime-module` is set, at the top level or for a service. **An error**, because the option's value
is ignored: `mcp-runtime.gen.ts` is emitted and the generated file imports it, and an emitter that
silently ignored a setting would produce output its author did not ask for.

The option made an application own a copy of generated logic. Nothing it was for needs it now: the
caller context is inferred from `deps.context`, and a handler returns `{ status, body, headers }` for
any response the document declares.

Remedy: remove the option and delete the module it pointed at. See [Upgrading](guides.md#upgrading).

### `tool-name-collision`

Two selected operations produce one tool name.

**Both are refused.** Keeping one would make the tool surface depend on which operation the emitter
reached first: a tool that answers, as the wrong operation.

Remedy: give one an `@operationId`, or set a per-service `tool-prefix`.
