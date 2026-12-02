import {
	jsDocComment,
	mediaTypeTypeOf,
	literal,
	objectKey,
	type EmittedResponse,
	type EmittedRoute,
	type RouteSchemaNames,
	statusCodesOf,
} from "typespec-http-zod";
import { annotationsFor, type DeclaredHints, type ToolAnnotations } from "./annotations.js";
import { bodyKindsOf, isJsonMediaType, membersOf } from "./bodies.js";
import type { SecurityRequirement } from "./runtime.js";

/**
 * **Rendering lives here, with everything else that produces text.**
 *
 * These two were declared beside the derivations that feed them, which read them straight into a
 * template. That put a compiler-reading module on the renderer's import path for the sake of a
 * `JSON.stringify`, so `tools.ts` -- which produces nothing but text -- transitively depended on
 * `@typespec/compiler` and `@typespec/http`. A derivation module reads the program; this one writes
 * the file; neither needs the other's dependencies.
 */

/** The requirements as a TypeScript literal, for the generated call site. */
function renderSecurity(requirements: readonly SecurityRequirement[]): string {
	return `[${requirements
		.map(
			(requirement) =>
				`{ ${Object.entries(requirement)
					.map(
						([scheme, scopes]) =>
							`${literal(scheme)}: [${scopes.map((s) => literal(s)).join(", ")}]`,
					)
					.join(", ")} }`,
		)
		.join(", ")}]`;
}

/** The annotations as a TypeScript object literal, for the generated call site. */
function renderAnnotations(annotations: ToolAnnotations): string {
	const entries = Object.entries(annotations).map(
		([key, value]) => `${key}: ${JSON.stringify(value)}`,
	);
	return `{ ${entries.join(", ")} }`;
}

/**
 * The helper types the generated signatures need, the same types the sibling emitter declares.
 *
 * **Emitted only where a signature uses one.** A generated file has to pass the lint of whatever
 * project it lands in, and `noUnusedLocals` is an error under the settings a consumer builds with:
 * a service with no parameters anywhere never uses `Fields`, and one whose every result carries no
 * validated body never uses `Produced`. Measured across the conformance corpus, that was 29 of 65
 * emitted files failing to compile.
 */
const FIELDS_HELPER = `/**
 * A validator's fields, or nothing at all when it declares none.
 *
 * **Zod 4 infers \`Record<string, never>\` for \`z.object({})\`.** That is a fair reading on its own -
 * no string key may exist - and lethal in an intersection: \`{ id: string } & Record<string, never>\`
 * makes \`id\` into \`string & never\`, so the input type is uninhabitable and the call site below
 * cannot compile. An empty model contributes nothing to an operation's input, so it becomes \`{}\`,
 * the identity of \`&\` over the object types an input is made of - not \`unknown\`, which an input
 * made of nothing else would then BE, and which the contract types' \`{}\` does not accept.
 */
type Fields<T> = string extends keyof T ? ([T[string]] extends [never] ? {} : T) : T;

`;

const PRODUCED_HELPER = `/**
 * What a handler must SUPPLY, as opposed to what it receives.
 *
 * An index signature and \`readonly\` are true of an inferred type without being obligations on a
 * producer, so both are dropped here - only where the shape has declared keys beside it, because an
 * index signature also arrives as a property's own declared type, where stripping it would destroy
 * the property.
 *
 * It is applied to the schema's INPUT, \`z.input\`, because that is what a result is checked against:
 * a property with a default may be left out, and an optional property is \`?: T\`, because
 * \`.exactOptional()\` refuses an explicit \`undefined\`. Both are what the contract types state.
 */
type ProducedKeyOf<T> = keyof {
	[K in keyof T as string extends K
		? never
		: number extends K
			? never
			: symbol extends K
				? never
				: K]: 0;
};

type Produced<T> = T extends (...args: never[]) => unknown
	? T
	: T extends readonly (infer Element)[]
		? readonly Produced<Element>[]
		: T extends object
			? [ProducedKeyOf<T>] extends [never]
				? { readonly [K in keyof T]: Produced<T[K]> }
				: {
						readonly [K in keyof T as string extends K
							? never
							: number extends K
								? never
								: symbol extends K
									? never
									: K]: Produced<T[K]>;
					}
			: T;
`;

const EMPTY_INPUT = "Record<string, never>";

/**
 * Where emitted output imports its runtime from: the copy this package writes beside it.
 *
 * **Always this module.** `runtime-module` used to replace it, and that made an application own a
 * copy of generated logic -- see the `runtime-module-removed` diagnostic.
 *
 * **Deliberately NOT `./runtime.gen.js`, which is what the sibling server emitter uses.** Both
 * emitters run `typespec-http-zod`, and a consumer who wants both surfaces may point them at one
 * output directory. `emitFile` has no duplicate-path detection -- measured, `@typespec/compiler`
 * 1.15.0 `dist/src/core/emitter-utils.js:19-27` -- so two emitters writing one path is a silent
 * last-writer-wins whose winner is decided by the ORDER of `emit:` in `tspconfig.yaml`. Measured
 * end to end: with divergent `seal-object-schemas`, one order produced 19 unsealed objects and the
 * other 11 unsealed plus 8 sealed, exit 0 and no diagnostic either time.
 *
 * Giving this package its own runtime filename means the only file the two can contest is
 * `schemas.gen.ts`, which is byte-identical under identical options.
 */
export const DEFAULT_RUNTIME_MODULE = "./mcp-runtime.gen.js";

export interface ToolEntry {
	readonly route: EmittedRoute;
	readonly names: RouteSchemaNames;
	readonly toolName: string;
	readonly requirements: readonly SecurityRequirement[];
	readonly description: string | undefined;
	readonly title: string | undefined;
	/** The hints the operation states in `x-mcp-annotations`, over those its method gives. */
	readonly hints: DeclaredHints;
}

/**
 * The validators that INTERSECT into the handler's input.
 *
 * A body the document says must not be flattened is NAMED rather than intersected: its index
 * signature would otherwise be imposed on every sibling, so an optional query parameter beside a
 * dictionary body would not compile. The document states the parameters and the body separately.
 */
function intersectedValidators(entry: ToolEntry): readonly string[] {
	const { names, route } = entry;
	/**
	 * **A cookie is merged like a header, and for the same reason.** A tool call carries neither, so
	 * neither is transport the tool can set - both are inputs the operation needs, and a tool's
	 * arguments are one object merged from every location the document declares. The alternative was
	 * to refuse the operation, which would remove a working tool over a distinction the MCP surface
	 * does not have.
	 */
	const groups = [names.path, names.query, names.header, names.cookie, names.body];
	return groups.filter(
		(name): name is string =>
			name !== undefined && (route.bodyProperty === undefined || name !== names.body),
	);
}

/**
 * The groups whose `.shape` the argument schema spreads: the same groups, with the query read from
 * `queryFields`.
 *
 * **A query group can be a pipe.** Where the document explodes a record or model into query keys, the
 * library's `query` validator gathers those keys back into one property before validating, and a pipe
 * has no `.shape`. A tool's arguments are already one JSON object, so there is nothing to gather: the
 * structural object the pipe validates is the schema a tool takes.
 */
function shapedValidators(entry: ToolEntry): readonly string[] {
	const { names } = entry;
	return intersectedValidators(entry).map((name) =>
		name === names.query && names.queryFields !== undefined ? names.queryFields : name,
	);
}

/** The handler's input type: the same intersection the sibling server emitter writes. */
function inputTypeOf(entry: ToolEntry): string {
	const parts = intersectedValidators(entry).map((name) => `Fields<z.infer<typeof ${name}>>`);
	if (entry.route.bodyProperty !== undefined && entry.names.body !== undefined) {
		// `?: T`, as the sibling server types it: an absent body is an absent key.
		const optionalMark = entry.route.optionalBody ? "?" : "";
		parts.push(
			`{ ${objectKey(entry.route.bodyProperty)}${optionalMark}: z.infer<typeof ${entry.names.body}> }`,
		);
	}
	const selected = selectedAcceptOf(entry);
	if (selected !== undefined) parts.push(`{ ${selected} }`);
	return parts.length === 0 ? EMPTY_INPUT : parts.join(" & ");
}

/**
 * **The `accept` literal a tool supplies itself**, on a route several operations share, as
 * `key: "literal"`.
 *
 * The server negotiates which operation answers, so its handler receives the one literal that reached
 * it, and the header validator leaves `accept` out. A tool IS one of those operations, so the literal
 * is known exactly here too: the handler receives it, and the caller is never asked for a value with
 * one answer. It was missing, so a handler typed for the server could not be registered as a tool.
 */
function selectedAcceptOf(entry: ToolEntry): string | undefined {
	const selected = entry.names.selectedAccept;
	return selected === undefined
		? undefined
		: `${objectKey(selected.name)}: ${literal(selected.value)}`;
}

/**
 * The tool's ARGUMENT schema: every group the document declares, merged into one object.
 *
 * **Merged here and nowhere else.** A tool takes one flat argument object; the document states the
 * path, query, header and body separately, and the library declares them separately. Merging is
 * this emitter's job.
 *
 * **Openness follows `seal-object-schemas`**, the same option every other emitted object follows.
 * There is no merged schema in the published document, so the document has no opinion on whether
 * the merge admits extra keys, and an emitter must not invent one.
 *
 * **A parameterless operation is SEALED**, which is what the MCP specification recommends and which
 * mirrors the handler's own declared input: `Record<string, never>` for an operation with no
 * parameters, and open otherwise.
 */
function inputSchemaOf(entry: ToolEntry, sealed: boolean): string {
	const constructor = sealed ? "z.strictObject" : "z.looseObject";
	const spreads = shapedValidators(entry).map((name) => `...${name}.shape`);
	/**
	 * **A decoded path parameter takes its VALUE schema, not the path validator's field.** That field
	 * is `z.preprocess(<decode>, <value schema>)`: it reads the segment TEXT a router extracts -
	 * `primitive.a` for `{.param}` - and hands on `a`. A tool argument is already the value, so through
	 * the decoder `{ param: "a" }` was refused as not the expansion the route declares, while
	 * `tools/list` published `param` as a plain string, and a value starting with the route's literal
	 * was rewritten without an error (issue #1). Six `@typespec/http-specs` path scenarios failed.
	 *
	 * Which parameters are decoded is the library's fact, `decodedPathParameters`, read rather than
	 * re-derived, so this cannot drift from the validator it overrides. The override comes after the
	 * spread, so it wins.
	 */
	const path = entry.names.path;
	if (path !== undefined) {
		for (const name of entry.route.decodedPathParameters) {
			spreads.push(`${objectKey(name)}: ${path}.shape[${literal(name)}].out`);
		}
	}
	if (entry.route.bodyProperty !== undefined && entry.names.body !== undefined) {
		/**
		 * **Optional where the document lets the body be absent.** It was required here while the
		 * handler's input said \`body?:\`, so a tool call omitting a body the document makes optional
		 * was refused before it reached the handler.
		 */
		const optional = entry.route.optionalBody ? ".exactOptional()" : "";
		spreads.push(`${objectKey(entry.route.bodyProperty)}: ${entry.names.body}${optional}`);
	}
	if (spreads.length === 0) return "z.strictObject({})";
	return `${constructor}({ ${spreads.join(", ")} })`;
}

/**
 * The status a result member is typed with: the codes its response answers with, written out.
 *
 * **Written out, never as Hono's group types**, because this file imports nothing from Hono. The
 * codes are the library's `statusCodesOf`, the same rule the server emitter and the contract types
 * read, so a tool's result and a handler's result agree member by member.
 */
function statusTypeOf(response: EmittedResponse, route: EmittedRoute): string {
	const codes = statusCodesOf(
		response,
		route.responses,
		(candidate) => candidate.schema !== undefined,
	);
	return codes.length === 0 ? "never" : codes.join(" | ");
}

/**
 * The union a handler returns: `{ status, body, headers }` for every response the document declares.
 *
 * **Data rather than a transport response**, so one handler object serves this tool surface and the
 * HTTP server the sibling emitter generates, and the result type is the same type in both files.
 */
function resultTypeOf(entry: ToolEntry): string {
	const members = membersOf(entry.route, entry.names).map((member) => {
		const { response } = member;
		const fields = [`readonly status: ${statusTypeOf(response, entry.route)}`];
		if (member.choosesMediaType && member.mediaType !== undefined) {
			fields.push(`readonly contentType: ${mediaTypeTypeOf(member.mediaType)}`);
		}
		switch (member.serving) {
			case "none":
				fields.push("readonly body?: undefined");
				break;
			case "stream":
				fields.push("readonly body: ByteStream");
				break;
			case "binary":
				/**
				 * **`ByteStream`, not `ReadableStream`, so a value typed by the contract types fits**, as
				 * the sibling server types it. The contract types state a binary body structurally, because
				 * they cannot name the platform stream; a platform stream still satisfies it.
				 */
				fields.push("readonly body: ByteStream | Uint8Array<ArrayBuffer> | ArrayBuffer");
				break;
			case "unvalidated":
				fields.push("readonly body: string");
				break;
			default:
				fields.push(`readonly body: Produced<z.input<typeof ${member.schemaName}>>`);
		}
		if (response.headers.length > 0) {
			/**
			 * Keyed by the WIRE name, as the document publishes it. `headers` itself is optional only when
			 * every header in it is, so a response declaring a required header cannot be returned without.
			 */
			const every = response.headers.every((header) => header.optional);
			const rendered = response.headers
				.map((header) =>
					header.optional
						? `readonly ${objectKey(header.name)}?: ${header.type} | undefined`
						: `readonly ${objectKey(header.name)}: ${header.type}`,
				)
				.join("; ");
			fields.push(`readonly headers${every ? "?" : ""}: { ${rendered} }`);
		}
		return `{ ${fields.join("; ")} }`;
	});
	const body =
		members.length <= 1
			? ` ${members[0] ?? "never"}`
			: members.map((member) => `\n\t| ${member}`).join("");
	return `export type ${resultTypeName(entry)} =${body};`;
}

/**
 * The published operation id with its first letter raised, and nothing else changed: the same name
 * the sibling emitter gives the same operation's result.
 */
function resultTypeName(entry: ToolEntry): string {
	const id = entry.route.operationId;
	return `${id.charAt(0).toUpperCase()}${id.slice(1)}Result`;
}

/**
 * The schema a tool publishes as its `outputSchema`, or `undefined` where it publishes none.
 *
 * **The body of the lowest exact 2xx or 3xx status**, the operation's plainest success, and only
 * where every success the document declares answers with that same body, served as JSON.
 *
 * **The second condition is MCP's, not a preference.** A tool declaring an `outputSchema` must return
 * `structuredContent` conforming to it on every result that is not an error, and the SDK client
 * enforces it: `@modelcontextprotocol/client` throws "has an output schema but did not return
 * structured content" for such a result. The runtime puts a body in `structuredContent` only when its
 * arm's schema is the published one, so an operation answering `201` with one body and `200` with
 * another, or `204` with none, would publish a schema one of its own successes cannot meet. A range
 * or `default` is never the published schema itself: neither names a status a caller can expect.
 */
function outputSchemaOf(entry: ToolEntry): string | undefined {
	const { responses } = entry.route;
	const successes = responses.flatMap((response, index) =>
		isSuccessStatus(response.status) ? [{ response, index }] : [],
	);
	const lowest = successes
		.filter((success) => typeof success.response.status === "number")
		.toSorted((a, b) => Number(a.response.status) - Number(b.response.status))[0];
	if (lowest === undefined) return undefined;
	const schema = entry.names.arms[lowest.index]?.schema;
	if (schema === undefined) return undefined;
	const servesSchemaAsJson = ({ response, index }: { response: EmittedResponse; index: number }) =>
		entry.names.arms[index]?.schema === schema &&
		!response.streamed &&
		!response.binary &&
		response.contentTypes.every(isJsonMediaType);
	return successes.every(servesSchemaAsJson) ? schema : undefined;
}

/** A 2xx or 3xx status key, exact or ranged. */
function isSuccessStatus(status: EmittedResponse["status"]): boolean {
	if (typeof status === "number") return status >= 200 && status < 400;
	return status === "2XX" || status === "3XX";
}

function inputSchemaName(entry: ToolEntry): string {
	return `${entry.route.operationId}Input`;
}

/** The banner every file this emitter generates carries. */
function generatedBanner(hint: string | undefined): string {
	const second =
		hint === undefined
			? "// Recompile the spec that produced it; edits here are overwritten on the next run."
			: `// Regenerate with: ${hint}`;
	return `// GENERATED by typespec-http-mcp from the TypeSpec service definition. DO NOT EDIT.\n${second}\n`;
}

export interface RenderedTools {
	readonly text: string;
	/** Operation ids that became tools. */
	readonly emitted: readonly string[];
}

export function renderTools(
	entries: readonly ToolEntry[],
	declaredOperationIds: readonly string[],
	options: {
		readonly sealed: boolean;
		readonly hint: string | undefined;
	},
): RenderedTools {
	const imported = new Set<string>();
	for (const entry of entries) {
		for (const name of [...intersectedValidators(entry), ...shapedValidators(entry)]) {
			imported.add(name);
		}
		if (entry.names.body !== undefined) imported.add(entry.names.body);
		for (const member of membersOf(entry.route, entry.names)) {
			const serving = member.serving;
			if ((serving === "json" || serving === "text") && member.schemaName !== undefined) {
				imported.add(member.schemaName);
			}
		}
		const outputSchema = outputSchemaOf(entry);
		if (outputSchema !== undefined) imported.add(outputSchema);
		imported.add(entry.names.responses);
	}

	/**
	 * Only the names a signature uses. `Awaitable` appears in the `Tools` properties and `toolResult`
	 * in each registration, so a service whose every operation is refused declares them and uses none
	 * -- `noUnusedLocals` is an error in the settings a consumer builds with.
	 *
	 * **Always the runtime this package writes beside the file.** It used to be whatever
	 * `runtime-module` named, which made an application own a copy of the rules below.
	 */
	const runtimeTypes = ["CallToolResult", "McpServer", "ServerContext", "ToolDeps"];
	if (entries.length > 0) runtimeTypes.push("Awaitable");
	const usesByteStream = entries.some((entry) =>
		membersOf(entry.route, entry.names).some((member) => {
			const serving = member.serving;
			return serving === "binary" || serving === "stream";
		}),
	);
	if (usesByteStream) runtimeTypes.push("ByteStream");
	const from = literal(DEFAULT_RUNTIME_MODULE);
	const runtimeImport = [
		...(entries.length > 0
			? [
					`import { completed, declaresTasks, requireTasksAttached, toolError, toolResult } from ${from};`,
				]
			: []),
		`import type { ${runtimeTypes.toSorted().join(", ")} } from ${from};`,
	].join("\n");
	const schemaImport =
		imported.size === 0
			? ""
			: `import { ${[...imported].toSorted().join(", ")} } from "./schemas.gen.js";\n`;

	/**
	 * Which helpers any signature actually needs. Read from the IR rather than from the rendered
	 * text: deciding anything by pattern-matching emitted output invites a class of defect that then
	 * has to be hunted for.
	 */
	const usesFields = entries.some((entry) => intersectedValidators(entry).length > 0);
	const usesProduced = entries.some((entry) =>
		membersOf(entry.route, entry.names).some((member) => {
			const serving = member.serving;
			return serving === "json" || serving === "text";
		}),
	);
	const helpers = `${usesFields ? FIELDS_HELPER : ""}${usesProduced ? PRODUCED_HELPER : ""}`;
	/** Every tool declares an input schema, so `z` is used exactly when there is a tool. */
	const usesZod = entries.length > 0;
	/**
	 * Every parameter is unread when nothing is registered, and `noUnusedParameters` is an error in
	 * the settings a consumer builds with. The underscore says the omission is deliberate. `Tools`'
	 * caller context is unread for the same reason, and `noUnusedLocals` refuses an unused type
	 * parameter unless its name starts with one.
	 */
	const u = entries.length === 0 ? "_" : "";

	const inputConsts = entries
		.map((entry) => `const ${inputSchemaName(entry)} = ${inputSchemaOf(entry, options.sealed)};`)
		.join("\n");

	const resultTypes = entries.map(resultTypeOf).join("\n\n");

	/**
	 * **A PROPERTY signature, not a method signature, and the difference is a check.** TypeScript
	 * compares a method signature's parameters bivariantly, so a handler declaring a richer caller
	 * context than `deps.context` produces would compile against the method form.
	 */
	const methods = entries
		.map((entry) => {
			const doc = jsDocComment(entry.description, "\t");
			return `${doc}\treadonly ${objectKey(entry.route.operationId)}: (ctx: C, input: ${inputTypeOf(entry)}) => Awaitable<${resultTypeName(entry)}>;`;
		})
		.join("\n");

	/** Every scope any selected operation demands, de-duplicated and ordered. */
	const scopes = [...new Set(entries.flatMap((entry) => [...entry.route.scopes]))].toSorted();
	const scopesLiteral = `[${scopes.map((scope) => literal(scope)).join(", ")}]`;

	const declaredUnion =
		declaredOperationIds.length === 0
			? "never"
			: declaredOperationIds.map((id) => literal(id)).join(" | ");

	/**
	 * **Registered in a deterministic order, sorted by tool name.**
	 *
	 * The MCP specification says a server SHOULD return tools in a deterministic order: it lets a
	 * client cache the list, and it improves prompt-cache hit rates when the tools are put in a
	 * model's context. Route order is not stable across spec edits; a name sort is.
	 */
	const ordered = [...entries].toSorted((a, b) => a.toolName.localeCompare(b.toolName));

	/**
	 * The body kinds the runtime cannot read off an arm, only where one applies: a JSON body is known
	 * from its media type, and most operations answer nothing else.
	 */
	const bodiesOf = (entry: ToolEntry): string => {
		const kinds = new Map<string, string[]>();
		for (const [status, mediaType, kind] of bodyKindsOf(entry.route, entry.names)) {
			kinds.set(status, [...(kinds.get(status) ?? []), `${literal(mediaType)}: ${literal(kind)}`]);
		}
		return kinds.size === 0
			? ""
			: `, bodies: { ${[...kinds].map(([status, byType]) => `${literal(status)}: { ${byType.join(", ")} }`).join(", ")} }`;
	};

	const registrations = ordered
		.map((entry) => {
			const operationId = entry.route.operationId;
			const title = entry.title === undefined ? "" : `\n\t\t\t\ttitle: ${literal(entry.title)},`;
			const description =
				entry.description === undefined
					? ""
					: `\n\t\t\t\tdescription: ${literal(entry.description)},`;
			/**
			 * **A tool the application lets answer with a task publishes no `outputSchema`.** The SDK
			 * turns a task from a tool that publishes one into a tool error, so a task tool is an ordinary
			 * tool without it, and its result carries the text alone on every request, inline or not.
			 */
			const published = outputSchemaOf(entry);
			const outputSchema =
				published === undefined
					? ""
					: `\n\t\t\t\t...(deferrable ? {} : { outputSchema: ${published} }),`;
			const declaredSchema =
				published === undefined ? "undefined" : `deferrable ? undefined : ${published}`;
			const declared = `{ arms: ${entry.names.responses}, outputSchema: ${declaredSchema}${bodiesOf(entry)} }`;
			/**
			 * **A parameterless tool must not DECLARE an argument it never reads.**
			 *
			 * `noUnusedParameters` is an error in the settings a consumer builds with, so `async (args,
			 * ...)` on an operation with no parameters is `TS6133` in a file they cannot edit. The
			 * callback still receives the argument; it is named `_args` so the compiler knows the
			 * omission is deliberate.
			 */
			const parameterless =
				intersectedValidators(entry).length === 0 && entry.route.bodyProperty === undefined;
			// The selected `accept` last, so a caller's own `accept` argument cannot replace it.
			const supplied = selectedAcceptOf(entry);
			const fields = [
				...(parameterless ? [] : ["...args"]),
				...(supplied === undefined ? [] : [supplied]),
			];
			const argument = fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`;
			const argumentName = parameterless ? "_args" : "args";
			return `	{
		const deferrable = taskable.has(${literal(operationId)});
		const tool = server.registerTool(
			${literal(entry.toolName)},
			{${title}${description}
				inputSchema: ${inputSchemaName(entry)},${outputSchema}
				annotations: ${renderAnnotations(annotationsFor(entry.route.verb, entry.hints, entry.title))},
			},
			async (${argumentName}, context) => {
				const ctx = deps.context(context, ${literal(entry.route.authentication)});
				if (ctx === null) return deps.noContext(context);
				const input: ${inputTypeOf(entry)} = ${argument};
				if (deferrable && deps.tasks !== undefined && declaresTasks(context)) {
					const call = { operationId: ${literal(operationId)}, input } as const;
					if ((await deps.tasks.decide?.(call, ctx, context)) !== "inline") {
						return deps.tasks.create(call, ctx, context);
					}
				}
				return toolResult(
					${declared},
					${literal(operationId)},
					await handlersFor(context).${operationId}(ctx, input),
				);
			},
		);
		if (deps.permits(${renderSecurity(entry.requirements)})) {
			registered.push(${literal(entry.toolName)});
		} else {
			tool.remove();
		}
	}`;
		})
		.join("\n");

	const toolCalls =
		ordered.length === 0
			? " never"
			: ordered
					.map(
						(entry) =>
							`\n\t| { readonly operationId: ${literal(entry.route.operationId)}; readonly input: ${inputTypeOf(entry)} }`,
					)
					.join("");

	/**
	 * **The same arms and the same rules as the registered tool, with `outputSchema` withheld** as it
	 * is for every tool that may answer with a task, so the result is the one the blocking call gives.
	 */
	const runCases = ordered
		.map(
			(entry) => `			case ${literal(entry.route.operationId)}:
				return completed(await toolResult(
					{ arms: ${entry.names.responses}, outputSchema: undefined${bodiesOf(entry)} },
					${literal(entry.route.operationId)},
					await handlers.${entry.route.operationId}(caller, call.input),
				));`,
		)
		.join("\n");
	const unknownCall =
		"throw new Error(`No tool of this service runs ${JSON.stringify((call as { readonly operationId?: unknown }).operationId)}.`);";
	const runTool =
		ordered.length === 0
			? `export async function runTool<C>(_handlers: Tools<C>, call: ToolCall, _caller: C): Promise<CallToolResult> {
	${unknownCall}
}`
			: `/** Each tool's argument schema, by operation: what \`runTool\` checks a stored call against. */
const TOOL_INPUTS: ReadonlyMap<string, z.ZodType> = new Map<string, z.ZodType>([${ordered.map((entry) => `[${literal(entry.route.operationId)}, ${inputSchemaName(entry)}]`).join(", ")}]);

export async function runTool<C>(handlers: Tools<C>, call: ToolCall, caller: C): Promise<CallToolResult> {
	const inputSchema = TOOL_INPUTS.get(call.operationId);
	if (inputSchema === undefined) {
		${unknownCall}
	}
	const checked = inputSchema.safeParse(call.input);
	if (!checked.success) {
		throw new Error(\`The stored input of \${call.operationId} no longer meets its tool's argument schema: \${checked.error.message}\`);
	}
	try {
		switch (call.operationId) {
${runCases}
		}
	} catch (error) {
		return completed(toolError(error));
	}
}`;

	const text = `${generatedBanner(options.hint)}
${usesZod ? 'import { z } from "zod";\n' : ""}${runtimeImport}
${schemaImport}
${helpers}
${inputConsts}
${resultTypes === "" ? "" : `\n${resultTypes}\n`}
/**
 * One handler per TOOL, each concretely typed from the schemas it validates against, returning
 * \`{ status, body, headers }\` for any response the document declares.
 *
 * **These are the same signatures a generated HTTP server emits for the same operations**, derived
 * from the same artefacts by the same rules, so ONE handler implementation serves both surfaces.
 * \`C\` is the caller context \`deps.context\` establishes.
 */
export interface Tools<${u}C = unknown> {
${methods}
}

/**
 * Every operation the SERVICE declares, whether or not it became a tool.
 *
 * **Not \`keyof Tools\`, and the difference is the whole reason this exists.** A tool set is a
 * selected SUBSET, and an application passes the same handler object to both surfaces, so a handler
 * for a non-tool operation is expected rather than surplus. Excluding against this union instead
 * keeps the removal guard exact: a key naming no declared operation is still \`never\`.
 */
export type DeclaredOperationId = ${declaredUnion};

/**
 * Refuses a handler set carrying an operation the spec no longer declares.
 *
 * Removal is the change the type system otherwise misses: adding an operation is a missing property
 * and changing one is a wrong signature, but removing one leaves a handler that compiles forever
 * against a tool nobody registers. The excess-property check catches it only on an object literal
 * assigned to an annotated target, so mapping every surplus key to \`never\` makes the refusal
 * structural instead.
 *
 * **Write the handler factory UNANNOTATED.** Annotating widens the value, \`T\` infers as the
 * annotation, \`Exclude<keyof T, DeclaredOperationId>\` becomes \`never\`, and this guard evaporates.
 */
export type ToolsExhaustive<T> = T & Record<Exclude<keyof T, DeclaredOperationId>, never>;

/**
 * Every scope any selected operation demands, for the Protected Resource Metadata document.
 *
 * **The one authentication fact this emitter can state that the SDK cannot.** RFC 9728's
 * \`scopes_supported\` is what a client reads to know which scopes to ask an Authorization Server
 * for, and it is exactly the union of what the spec's \`@useAuth\` declares. Everything else about
 * authentication -- verifying a token, building the metadata document, answering a 401 with a
 * \`WWW-Authenticate\` challenge -- is the SDK's, and is not reimplemented here. Pass this to
 * \`buildOAuthProtectedResourceMetadata\`'s \`scopesSupported\`.
 *
 * Empty where the service declares no scopes, which is a fact rather than an absence: a bearer or
 * api-key scheme demands none.
 */
export const SCOPES_SUPPORTED = ${scopesLiteral} as const;

/** Every tool this file registers, in the order it registers them. */
export const TOOL_NAMES = [${ordered.map((entry) => literal(entry.toolName)).join(", ")}] as const;

/**
 * Register every tool this service declares, onto a server the APPLICATION owns.
 *
 * **The server is passed in, never constructed here.** The application owns the transport, the
 * session lifetime and the authentication that precedes both; this file owns the tool definitions
 * and the dispatch into handlers, and nothing else.
 *
 * **\`deps.permits\` is consulted at REGISTRATION, not at call time**, because the MCP specification
 * says a tool set may vary by the authorisation presented on the request. A caller does not see a
 * tool they cannot call. Returns the names actually registered, which is the only way an application
 * can observe a grant that selected nothing.
 */
export function registerTools<C, T extends Tools<C>>(
	${u}server: McpServer,
	${u}handlersFor: (context: ServerContext) => ToolsExhaustive<T>,
	${u}deps: ToolDeps<C, ToolCall>,
): readonly string[] {
	const registered: string[] = [];${entries.length === 0 ? "" : "\n\tconst taskable = new Set<string>(deps.tasks?.operations ?? []);\n\tif (taskable.size > 0) requireTasksAttached(server);"}
${registrations}
	return registered;
}

/**
 * One tool call, as the work behind an MCP task receives it: the operation and the input its handler
 * is given. \`deps.tasks.create\` is handed one, and passes on whatever its store needs to run it later.
 */
export type ToolCall =${toolCalls};

/**
 * Run one tool call through its handler and its declared responses, and answer what the tool answers
 * when \`deps.tasks\` lists it, which publishes no \`outputSchema\` and so carries no
 * \`structuredContent\`: the work behind a task settles with this.
 *
 * **Throws only for a call this service can no longer run**: one naming an operation it has no tool
 * for, as a store shared by several services can hand it, or one whose stored input its tool's
 * argument schema no longer accepts, as a task that outlived a deploy can. Both are faults below the
 * tool: settle the task \`failed\`, not \`completed\`. The handler is not called.
 *
 * **Otherwise it never throws.** A thrown error, and a result the document does not declare, answer the tool error
 * McpServer answers for them, so the task completes with \`isError\` exactly as the blocking call would
 * have. The Tasks extension reserves a \`failed\` task for a protocol error. Every answer carries the
 * \`resultType: "complete"\` the blocking answer carries on the wire.
 */
${runTool}
`;

	return { text, emitted: entries.map((entry) => entry.route.operationId) };
}
