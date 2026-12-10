import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { describe, expect, it } from "vitest";
import { compileFixture } from "../support/compile-fixture.js";
import { type Client, clientFor, type Generated } from "../support/mcp-client.js";

/**
 * **A tool's published `inputSchema` answers every argument as the tool's validator does**, for the
 * three shapes `@typespec/openapi3` 1.18 publishes differently from 1.17: a tuple, held to its
 * length; a named list, reduced to its canonical declaration where the request does not reshape its
 * element; and an enum member renamed with `@encodedName`, validated as that name.
 *
 * A client checks its arguments against the `inputSchema` from `tools/list` before it calls; the
 * tool checks them against its validator. Where the two disagree, a client is refused what it was
 * told it could send, or sends what it was told it could not. So each argument goes both ways over
 * the wire: graded by the SDK client's own JSON Schema validator against the listed `inputSchema`,
 * and sent with `tools/call`, where the validator either hands it to the handler or refuses it.
 *
 * At openapi3's default, OpenAPI 3.0, a tuple is any values of its length, since 3.0 has no
 * `prefixItems`; at 3.1 each position is checked. Both are graded.
 */

const here = fileURLToPath(new URL(".", import.meta.url));

interface ListedTool {
	readonly name: string;
	readonly inputSchema: Record<string, unknown>;
}

async function clientAt(versions?: readonly string[]): Promise<Client> {
	const compiled = await compileFixture(here, "inputschema", {
		outName: `inputschema-${versions?.join("_") ?? "default"}`,
		...(versions === undefined ? {} : { openapiVersions: versions }),
	});
	expect(compiled.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
	const generated = (await import(join(compiled.outDir, "mcp.gen.ts"))) as unknown as Generated;
	return clientFor(generated, { status: 204 });
}

const book = {
	title: "Dune",
	stock: "inStock",
	edition: { binding: "paperback" },
	place: [3, "b"],
	tags: [{ label: "sf" }],
	labels: [{ id: "l1", text: "signed" }],
};

/** One argument, and whether the validator accepts it at each version. */
interface Probe {
	readonly why: string;
	readonly tool: "createBook" | "findByStock";
	readonly args: Record<string, unknown>;
	readonly at30: boolean;
	readonly at31: boolean;
}

const PROBES: readonly Probe[] = [
	{ why: "a valid book", tool: "createBook", args: book, at30: true, at31: true },
	// The tuple `[int32, string]`.
	{
		why: "a tuple's positions swapped",
		tool: "createBook",
		args: { ...book, place: ["b", 3] },
		at30: true,
		at31: false,
	},
	{
		why: "a tuple one short",
		tool: "createBook",
		args: { ...book, place: [3] },
		at30: false,
		at31: false,
	},
	{
		why: "a tuple empty",
		tool: "createBook",
		args: { ...book, place: [] },
		at30: false,
		at31: false,
	},
	{
		why: "a tuple one long",
		tool: "createBook",
		args: { ...book, place: [3, "b", 4] },
		at30: false,
		at31: false,
	},
	// The named lists `Tags`, whose element the create does not reshape, and `Labels`, whose it does.
	{
		why: "a named list empty",
		tool: "createBook",
		args: { ...book, tags: [], labels: [] },
		at30: true,
		at31: true,
	},
	{
		why: "a named list's element missing its property",
		tool: "createBook",
		args: { ...book, tags: [{}] },
		at30: false,
		at31: false,
	},
	{
		why: "a named list that is not a list",
		tool: "createBook",
		args: { ...book, tags: { label: "sf" } },
		at30: false,
		at31: false,
	},
	{
		why: "a reshaped named list without its read-only id",
		tool: "createBook",
		args: { ...book, labels: [{ text: "signed" }] },
		at30: true,
		at31: false,
	},
	{
		why: "a reshaped named list's element missing its property",
		tool: "createBook",
		args: { ...book, labels: [{ id: "l1" }] },
		at30: false,
		at31: false,
	},
	// Enum members renamed with `@encodedName`.
	{
		why: "an integer member's encoded name",
		tool: "createBook",
		args: { ...book, stock: "discontinued" },
		at30: true,
		at31: true,
	},
	{
		why: "a string member's encoded name",
		tool: "createBook",
		args: { ...book, stock: "backorder" },
		at30: true,
		at31: true,
	},
	{
		why: "a renamed integer member's value",
		tool: "createBook",
		args: { ...book, stock: 2 },
		at30: false,
		at31: false,
	},
	{
		why: "a renamed string member's value",
		tool: "createBook",
		args: { ...book, stock: "delayed" },
		at30: false,
		at31: false,
	},
	{
		why: "a renamed member's name",
		tool: "createBook",
		args: { ...book, stock: "RETIRED" },
		at30: false,
		at31: false,
	},
	{
		why: "a default naming a renamed member, omitted",
		tool: "createBook",
		args: { ...book, restock: undefined },
		at30: true,
		at31: true,
	},
	{
		why: "a discriminator of a fully renamed integer enum, dispatched to its subtype",
		tool: "createBook",
		args: { ...book, edition: { binding: "hardcover", jacket: true } },
		at30: true,
		at31: true,
	},
	{
		// As the document reads it: the base `Edition` is one of the base's own alternatives.
		why: "a subtype missing what it requires, accepted as the base",
		tool: "createBook",
		args: { ...book, edition: { binding: "hardcover" } },
		at30: true,
		at31: true,
	},
	{
		why: "a discriminator as its member's name",
		tool: "createBook",
		args: { ...book, edition: { binding: "HARDCOVER", jacket: true } },
		at30: false,
		at31: false,
	},
	{
		why: "a discriminator as its integer value",
		tool: "createBook",
		args: { ...book, edition: { binding: 1, jacket: true } },
		at30: false,
		at31: false,
	},
	{
		why: "a query parameter as an encoded name",
		tool: "findByStock",
		args: { stock: "discontinued", binding: "hardcover" },
		at30: true,
		at31: true,
	},
	{
		why: "a query parameter as a renamed member's value",
		tool: "findByStock",
		args: { stock: 2 },
		at30: false,
		at31: false,
	},
];

async function grade(client: Client, version: "at30" | "at31"): Promise<string[]> {
	const listed = (await client.rpc("tools/list")) as { tools: ListedTool[] };
	const validator = new AjvJsonSchemaValidator();
	const disagreements: string[] = [];
	for (const probe of PROBES) {
		const schema = listed.tools.find((tool) => tool.name === probe.tool)?.inputSchema;
		if (schema === undefined) throw new Error(`${probe.tool} is not listed`);
		// Sent as JSON, so a property set to `undefined` is absent on both sides.
		const args = JSON.parse(JSON.stringify(probe.args)) as Record<string, unknown>;
		const published = validator.getValidator(schema)(args).valid;
		const called = (await client.rpc("tools/call", { name: probe.tool, arguments: args })) as {
			isError?: boolean;
		};
		const accepted = called.isError !== true;
		if (published !== accepted || accepted !== probe[version]) {
			disagreements.push(
				`${probe.why}: inputSchema ${published ? "accepts" : "refuses"}, the tool ${accepted ? "accepts" : "refuses"}, expected ${probe[version] ? "accepted" : "refused"}`,
			);
		}
	}
	return disagreements;
}

describe("a tool's inputSchema answers as its validator does", () => {
	it("where openapi3 publishes 3.0, its default", async () => {
		expect(await grade(await clientAt(), "at30")).toEqual([]);
	});

	it("where openapi3 publishes 3.1", async () => {
		expect(await grade(await clientAt(["3.1.0"]), "at31")).toEqual([]);
	});

	/**
	 * **A named list is reduced to its canonical declaration where the request does not reshape its
	 * element.** At 3.0 the create reshapes `Label`, whose read-only `id` it may leave out, and not
	 * `Tag`: so the tool's argument holds `Tags` and `LabelsCreate`, and no `TagsCreate` is declared.
	 */
	it("reduces a named list the request does not reshape", async () => {
		await clientAt();
		const schemas = readFileSync(
			join(here, ".out", "inputschema-default", "schemas.gen.ts"),
			"utf8",
		);
		const declared = [...schemas.matchAll(/export const (\w+Schema) =/g)].map((m) => m[1]);
		expect(declared).toContain("tagsSchema");
		expect(declared).toContain("labelsCreateSchema");
		expect(declared).not.toContain("tagsCreateSchema");
	});

	/**
	 * **Published at 3.0 and 3.1 together, a tuple has no one validator**: 3.0 checks its length, 3.1
	 * each position too. The library refuses it, so no tool is published that one document contradicts.
	 * `Label`'s read-only `id` is refused beside it, for the same reason: 3.0 lets a request leave it
	 * out and 3.1 does not.
	 */
	it("is refused where openapi3 publishes 3.0 and 3.1 together", async () => {
		const compiled = await compileFixture(here, "inputschema", {
			outName: "inputschema-3.0.0_3.1.0",
			openapiVersions: ["3.0.0", "3.1.0"],
		});
		expect(
			compiled.diagnostics
				.filter((d) => d.severity === "error")
				.map((d) => d.code)
				.toSorted(),
		).toEqual(["typespec-http-zod/ambiguous-read-only", "typespec-http-zod/ambiguous-tuple"]);
	});

	/**
	 * Non-vacuity: a handler that ran for every probe would agree with a schema that refused nothing.
	 * The tool must both accept and refuse, and an accepted call reach the handler with the value sent.
	 */
	it("hands the handler the encoded name and the tuple as sent", async () => {
		const client = await clientAt(["3.1.0"]);
		await client.rpc("tools/call", {
			name: "createBook",
			arguments: { ...book, stock: "discontinued", labels: [{ id: "l1", text: "signed" }] },
		});
		expect(client.received.get("createBook")).toMatchObject({
			stock: "discontinued",
			restock: "discontinued",
			place: [3, "b"],
		});
		expect(PROBES.filter((probe) => probe.at31).length).toBeGreaterThan(3);
		expect(PROBES.filter((probe) => !probe.at31).length).toBeGreaterThan(3);
	});
});
