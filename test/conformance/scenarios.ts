import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CompilerOptions, NodeHost, resolveCompilerOptions } from "@typespec/compiler";

export const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const specs = join(packageRoot, "node_modules", "@typespec", "http-specs", "specs");

/** One scenario `@typespec/http-specs` declares: its entry point, and a name safe as a directory. */
export interface ScenarioSource {
	readonly name: string;
	readonly main: string;
}

function mainsUnder(dir: string, found: string[] = []): string[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) mainsUnder(full, found);
		else if (entry.name === "main.tsp") found.push(full);
	}
	return found;
}

/** Every scenario the corpus declares, named by its path with `/` spelt `__`. */
export function corpusScenarios(): ScenarioSource[] {
	return mainsUnder(specs).map((main) => ({
		name: main
			.slice(specs.length + 1)
			.replace(/\/main\.tsp$/, "")
			.replaceAll("/", "__"),
		main,
	}));
}

/**
 * The compiler options a scenario's own `tspconfig.yaml` declares, or none.
 *
 * **A scenario is compiled as the project its author wrote, config included.**
 * `type/union/discriminated/extends` ships a `tspconfig.yaml` enabling the compiler's
 * `union-extends` feature, and without it the compiler refuses the spec (`union-extends-disabled`)
 * before any emitter runs, so no tool surface is written at all. A project using the feature
 * configures it the same way, so the config is read rather than the scenario excused.
 *
 * **Only the scenario's own file, never one found by walking up**, or the compile would read
 * whatever `tspconfig.yaml` the machine running the suite has above the corpus.
 */
export async function projectOptionsOf(main: string): Promise<CompilerOptions> {
	const directory = dirname(main);
	if (!existsSync(join(directory, "tspconfig.yaml"))) return {};
	const [options, diagnostics] = await resolveCompilerOptions(NodeHost, {
		entrypoint: main,
		cwd: directory,
	});
	if (diagnostics.length > 0) {
		throw new Error(`${main}: tspconfig.yaml: ${diagnostics.map((d) => d.message).join("; ")}`);
	}
	return options;
}
