// Fails the build when a page in dist lacks this site's own styles, or when the
// home page's layout loses to Starlight's. Runs after every `pnpm run build`.
//
//   node scripts/check-styles.mjs [dist]
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dist = process.argv[2] ?? "dist";
// Text from each stylesheet that survives minification.
const everyPage = {
	"the palette (src/styles/palette.css)": "--pn-hero:",
	"the heading font (src/styles/palette.css)": "font-family:Bricolage Grotesque Variable",
	"the screenshot and table styles (src/styles/podnotes.css)": ".pn-shot",
};

/** A page's CSS in cascade order, inline and linked. */
const cssOf = (html) =>
	[...html.matchAll(/<style\b[^>]*>(.*?)<\/style>|<link\b[^>]*\srel="stylesheet"[^>]*>/gs)]
		.map(
			([tag, inline]) =>
				inline ?? readFileSync(join(dist, tag.match(/\shref="([^"?]+)/)[1]), "utf8"),
		)
		.join("\n");

const problems = [];
let checked = 0;
for (const file of globSync("**/*.html", { cwd: dist }).sort()) {
	const html = readFileSync(join(dist, file), "utf8");
	if (html.includes('http-equiv="refresh"')) continue;
	checked++;
	const css = cssOf(html);
	const page = `/${file.replace(/index\.html$/, "")}`;
	for (const [name, text] of Object.entries(everyPage)) {
		if (!css.includes(text)) problems.push(`${page} is missing ${name}`);
	}
	if (page !== "/") continue;
	// Starlight indents every page with a sidebar, at the same specificity as the rule in
	// landing.css that undoes it. The later one wins.
	const indents = [...css.matchAll(/([^{}]+)\{[^{}]*--sl-content-inline-start:/g)];
	if (!indents.at(-1)?.[1].includes("[data-has-hero]")) {
		problems.push(
			"/ has an empty column on the left: src/styles/landing.css must come after Starlight's CSS",
		);
	}
}
if (checked === 0) problems.push(`No pages in ${dist}`);
if (problems.length > 0) {
	console.error(`Broken styles:\n${problems.join("\n")}`);
	process.exit(1);
}
console.log(`All ${checked} pages have the site's styles.`);
