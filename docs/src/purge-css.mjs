// Drops the CSS that a built page cannot use from its inline stylesheet, about a quarter of
// it on the home page. The styles come before the title in the page, so without them the
// title arrives and paints sooner. A rule stays when the page or a script has the names in
// its selector, so what a script adds later keeps its styles.
import { globSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PurgeCSS } from "purgecss";

/** Prose has words like "code" and "details", so an element's name counts only in `<` or quotes. */
const namesIn = (text) => {
	// With a variant's prefix, as in `dark:sl-hidden`.
	const names = text.match(/[\w-]+(:[\w-]+)?/g) ?? [];
	return {
		tags: text.match(/(?<=[<"'`])[a-z][\w-]*/g) ?? [],
		classes: names,
		ids: names,
		attributes: { names, values: names },
		undetermined: [],
	};
};

/** @type {import("astro").AstroIntegration} */
export const purgeCss = {
	name: "podnotes-purge-css",
	hooks: {
		"astro:build:done": async ({ dir }) => {
			const dist = fileURLToPath(dir);
			// Pagefind marks the words that a search finds.
			const scripts = [
				...globSync(path.join(dist, "_astro/*.js")),
				path.join(dist, "pagefind/pagefind.js"),
			]
				.map((file) => readFileSync(file, "utf8"))
				.join("\n");
			for (const file of globSync(path.join(dist, "**/*.html"))) {
				const html = readFileSync(file, "utf8");
				// Astro writes all of a page's styles into the first tag. A redirect has none.
				const css = html.match(/<style>(.*?)<\/style>/s)?.[1];
				if (!css) continue;
				const [purged] = await new PurgeCSS().purge({
					content: [{ raw: html.replace(css, "") + scripts, extension: "html" }],
					css: [{ raw: css }],
					defaultExtractor: namesIn,
				});
				writeFileSync(
					file,
					html.replace(css, () => purged.css),
				);
			}
		},
	},
};
