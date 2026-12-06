import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { compileFixture } from "../support/compile-fixture.js";
import { typecheckEmitted } from "../support/typecheck-emitted.js";

/**
 * **Hints an operation states in `x-mcp-annotations`.** See `declared.tsp` and `refused.tsp`.
 *
 * The method's hints are graded against IANA's registry in `test/annotations`; these grade what the
 * extension adds over them, what it may not touch, and that the document publishes the same fact
 * the tool list carries.
 */

const here = fileURLToPath(new URL(".", import.meta.url));

/** The `annotations` the emitted registration of `tool` carries, as written. */
const annotationsOf = (source: string, tool: string): string => {
	const found = new RegExp(
		`registerTool\\(\\s*"${tool}",[\\s\\S]*?annotations: (\\{[^}]*\\})`,
	).exec(source);
	if (found?.[1] === undefined) throw new Error(`no registration of ${tool}`);
	return found[1];
};

describe("hints an operation states in x-mcp-annotations", () => {
	let outDir: string;
	let source: string;
	let diagnostics: readonly { readonly code: string; readonly severity: string }[];

	beforeAll(async () => {
		const compiled = await compileFixture(here, "declared", {
			outName: "declaredhints",
			withDocument: true,
		});
		outDir = compiled.outDir;
		diagnostics = compiled.diagnostics;
		source = readFileSync(join(outDir, "mcp.gen.ts"), "utf8");
	}, 300_000);

	it("compiles with no diagnostic of its own, and the emitted file typechecks", () => {
		expect(diagnostics.filter((d) => d.code.endsWith("invalid-tool-annotations"))).toEqual([]);
		const { output, failed } = typecheckEmitted(outDir);
		expect(output).toBe("");
		expect(failed).toBe(false);
	});

	it("writes a PUT's stated hints beside the method's, and its title", () => {
		expect(annotationsOf(source, "shelveBook")).toBe(
			'{ title: "Shelve a book", readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false }',
		);
	});

	it("writes a GET's stated open world beside the method's read-only", () => {
		expect(annotationsOf(source, "readShelf")).toBe(
			'{ title: "Read a shelf", readOnlyHint: true, idempotentHint: true, openWorldHint: false }',
		);
	});

	it("takes a DELETE's stated destructiveHint when it agrees with the method", () => {
		expect(annotationsOf(source, "deleteBook")).toBe(
			'{ title: "Delete a book", readOnlyHint: false, idempotentHint: true, destructiveHint: true, openWorldHint: false }',
		);
	});

	/** Non-vacuity: an operation that states nothing gets the method's hints alone, as before. */
	it("leaves a POST that states nothing with the method's hints alone, its title escaped", () => {
		expect(annotationsOf(source, "createBook")).toBe(
			'{ title: "Order a \\"new\\" book", readOnlyHint: false, idempotentHint: false }',
		);
	});

	it("is published in the OpenAPI document beside the operation", () => {
		const document = readFileSync(join(outDir, "openapi", "openapi.json"), "utf8");
		expect(document).toContain('"x-mcp-annotations"');
		expect(document).toContain('"openWorldHint": false');
	});
});

describe("x-mcp-annotations that can't be read as hints", () => {
	let messages: readonly { readonly code: string; readonly message: string }[];

	beforeAll(async () => {
		const compiled = await compileFixture(here, "refused", { outName: "declaredrefused" });
		messages = compiled.messages.filter((each) => each.code.endsWith("invalid-tool-annotations"));
	}, 300_000);

	it.each([
		["updateBook", "'readOnlyHint' is the operation's method's to state"],
		["moveBook", "'title' is not a hint it may state"],
		["tagBook", "'openWorldHint' must be true or false"],
		["releaseBook", "it must be an object of booleans"],
		["readShelf", "'destructiveHint' means nothing for a GET"],
		["deleteBook", "'destructiveHint: false' says a DELETE only adds"],
	])("refuses %s, saying why", (operation, why) => {
		const found = messages.find((each) => each.message.includes(`'${operation}'`));
		expect(found?.message).toContain(why);
	});

	it("warns of each, one apiece", () => {
		expect(messages).toHaveLength(6);
	});
});
