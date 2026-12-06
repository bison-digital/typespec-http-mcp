/**
 * The MCP tool hints, derived from the method's own semantics.
 *
 * **Every value here comes from RFC 9110, and the oracle that grades it is IANA's HTTP Method
 * Registry** -- a table a third party publishes, not the one below. An arm that recomputed
 * `verb in {GET, HEAD}` from this same map would agree with any mistake it contains.
 *
 * | hint | source |
 * | --- | --- |
 * | `readOnlyHint` | RFC 9110 s9.2.1, safe methods |
 * | `idempotentHint` | RFC 9110 s9.2.2, idempotent methods |
 * | `destructiveHint` | `true` for DELETE; otherwise what the operation states in `x-mcp-annotations` |
 * | `openWorldHint` | what the operation states in `x-mcp-annotations`; never derived |
 * | `title` | `@summary`, as the tool's own `title` is |
 *
 * **What a method can't tell, an operation states in a published extension.** Whether a PUT
 * replaces data or only adds to it, and whether an operation reaches anything beyond the service,
 * are facts no HTTP keyword carries. An operation states them with
 * `@extension("x-mcp-annotations", #{ destructiveHint: false, openWorldHint: false })`, which
 * `@typespec/openapi3` publishes beside the operation, so a reader of the document sees the same
 * fact the tool list carries: an extension, not a decorator only this emitter reads. It may state
 * those two hints and nothing else: `readOnlyHint` and `idempotentHint` stay the method's, so an
 * operation can't declare a GET destructive or a POST idempotent without its method saying so, and
 * a DELETE stays destructive.
 */

/** Safe methods: RFC 9110 s9.2.1. A safe method is also idempotent, s9.2.2. */
const SAFE = new Set(["get", "head"]);

/** Idempotent methods: RFC 9110 s9.2.2. */
const IDEMPOTENT = new Set(["get", "head", "put", "delete"]);

export interface ToolAnnotations {
	readonly title?: string;
	readonly readOnlyHint?: boolean;
	readonly idempotentHint?: boolean;
	readonly destructiveHint?: boolean;
	readonly openWorldHint?: boolean;
}

/** The OpenAPI extension an operation states the hints its method can't tell in. */
export const ANNOTATIONS_EXTENSION = "x-mcp-annotations";

/** The hints an operation may state in `x-mcp-annotations`: those no method tells. */
export interface DeclaredHints {
	readonly destructiveHint?: boolean;
	readonly openWorldHint?: boolean;
}

/** The hints `x-mcp-annotations` may hold. */
const DECLARABLE: ReadonlySet<string> = new Set(["destructiveHint", "openWorldHint"]);

/** The hints the method states, which `x-mcp-annotations` may not. */
const DERIVED: ReadonlySet<string> = new Set(["readOnlyHint", "idempotentHint"]);

/**
 * The hints an operation's `x-mcp-annotations` states, or why it can't be read: a value that isn't
 * an object, a key that isn't one of the two it may hold, a hint the method already states, a value
 * that isn't a boolean, `destructiveHint` on a safe method, which MCP reads only for a tool that
 * isn't read-only, or `destructiveHint: false` on a DELETE, which removes what it targets and so is
 * never only additive. Absent, it states nothing.
 */
export function declaredHints(
	verb: string,
	value: unknown,
): { readonly hints: DeclaredHints } | { readonly problem: string } {
	if (value === undefined) return { hints: {} };
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return { problem: "it must be an object of booleans" };
	}
	const hints: { destructiveHint?: boolean; openWorldHint?: boolean } = {};
	for (const [key, hint] of Object.entries(value)) {
		if (DERIVED.has(key)) {
			return {
				problem: `'${key}' is the operation's method's to state (RFC 9110), not the extension's`,
			};
		}
		if (!DECLARABLE.has(key)) {
			return {
				problem: `'${key}' is not a hint it may state: only destructiveHint and openWorldHint`,
			};
		}
		if (typeof hint !== "boolean") return { problem: `'${key}' must be true or false` };
		if (key === "destructiveHint") hints.destructiveHint = hint;
		else hints.openWorldHint = hint;
	}
	const method = verb.toLowerCase();
	if (hints.destructiveHint !== undefined && SAFE.has(method)) {
		return {
			problem: `'destructiveHint' means nothing for a ${verb.toUpperCase()}, which is read-only`,
		};
	}
	if (hints.destructiveHint === false && method === "delete") {
		return {
			problem: `'destructiveHint: false' says a DELETE only adds, and a DELETE removes what it targets (RFC 9110)`,
		};
	}
	return { hints };
}

/**
 * What this emitter states about a method, and what it deliberately leaves unsaid.
 *
 * - `readOnlyHint` and `idempotentHint` are written in BOTH directions, because the document's
 *   method makes both derivable. A method that isn't safe asks for a change, and POST and PATCH are
 *   explicitly not idempotent: saying so is a fact rather than a guess. `readOnlyHint: false` is
 *   also MCP's default, but a tool list read without the defaults the specification gives would
 *   otherwise say nothing about whether a tool writes.
 * - `destructiveHint: true` for DELETE only. **Omitted for POST and PATCH**, where MCP's default of
 *   `true` stands: the document gives no basis to contradict it, and an emitter must not invent one.
 * - `openWorldHint` is written only where the operation states it (`x-mcp-annotations`). Whether
 *   an operation reaches beyond this service is not something any OpenAPI keyword states.
 * - `destructiveHint` and `openWorldHint` as the operation states them in `x-mcp-annotations`, over
 *   what the method gives (`declaredHints`).
 * - `title` as `@summary` gives it, the same text as the tool's own `title`: MCP shows the tool's
 *   first, and a client that reads only the annotations still finds one.
 */
export function annotationsFor(
	verb: string,
	declared: DeclaredHints = {},
	title?: string,
): ToolAnnotations {
	const method = verb.toLowerCase();
	const annotations: {
		title?: string;
		readOnlyHint?: boolean;
		idempotentHint?: boolean;
		destructiveHint?: boolean;
		openWorldHint?: boolean;
	} = {};
	if (title !== undefined) annotations.title = title;
	annotations.readOnlyHint = SAFE.has(method);
	annotations.idempotentHint = IDEMPOTENT.has(method);
	if (method === "delete") annotations.destructiveHint = true;
	if (declared.destructiveHint !== undefined)
		annotations.destructiveHint = declared.destructiveHint;
	if (declared.openWorldHint !== undefined) annotations.openWorldHint = declared.openWorldHint;
	return annotations;
}
