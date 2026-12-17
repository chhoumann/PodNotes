import { Notice } from "obsidian";
import type { Rendered } from "src/TemplateEngine";

/** Shows each distinct warning once. Call it where the user acted, never where a template renders. */
export function showTemplateWarnings(...rendered: Rendered[]): void {
	for (const warning of new Set(rendered.flatMap(({ warnings }) => warnings))) {
		new Notice(warning);
	}
}
