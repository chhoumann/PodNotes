// @ts-check
import { fileURLToPath } from "node:url";
import { satteri } from "@astrojs/markdown-satteri";
import { createObsidianDocsConfig } from "./src/obsidian-guide-theme/config/createObsidianDocsConfig.ts";
import { renderMermaid } from "./src/obsidian-guide-theme/lib/mermaid.ts";
import { wrapTables } from "./src/obsidian-guide-theme/lib/wrap-tables.ts";
import {
	podnotesLegacyAnchors,
	podnotesMedia,
	podnotesShortCode,
	podnotesStackedTables,
} from "./src/podnotes-markdown.mjs";
import { purgeCss } from "./src/purge-css.mjs";

const siteUrl = "https://podnotes.obsidian.guide";

const theme = createObsidianDocsConfig({
	name: "PodNotes",
	slug: "podnotes",
	icon: { src: "/brand/podnotes-mark.svg" },
	tagline:
		"A podcast player for Obsidian that plays beside your notes, captures timestamp links, and creates a note for every episode.",
	repoUrl: "https://github.com/chhoumann/PodNotes",
	siteUrl,
	editBaseUrl: "https://github.com/chhoumann/PodNotes/edit/master/docs/",
	// The 301 in public/_redirects comes first on the published site.
	redirects: { "/update-2-25/": "/upgrade/" },
	sidebar: [
		{
			label: "Start here",
			items: ["index", "getting-started", "mobile"],
		},
		{
			label: "Listen",
			items: [
				"podcasts",
				"player",
				"private-feeds",
				"playlists",
				"local_files",
				"transcripts",
				"transcription-providers",
			],
		},
		{ label: "Take notes", items: ["timestamps", "notes"] },
		{ label: "Your library", items: ["sync", "import_export"] },
		{ label: "Automate", items: ["QuickAdd", "api"] },
		{
			label: "Reference",
			items: ["settings", "commands", "templates", "transcription-reference"],
		},
		{ label: "Help", items: ["faq", "save-problems", "upgrade"] },
	],
	head: [
		{
			// A page low in the sidebar opens with its entry in sight.
			tag: "script",
			attrs: { type: "module" },
			content: `const pane = document.querySelector(".sidebar-pane");
const here = pane?.querySelector('[aria-current="page"]');
if (here && here.getBoundingClientRect().bottom > innerHeight - 24) pane.scrollTop += here.getBoundingClientRect().top - innerHeight / 2;`,
		},
		// Before the theme's own, so these win.
		{
			tag: "meta",
			attrs: {
				name: "theme-color",
				content: "#fbf8f3",
				media: "(prefers-color-scheme: light)",
			},
		},
		{
			tag: "meta",
			attrs: {
				name: "theme-color",
				content: "#15100d",
				media: "(prefers-color-scheme: dark)",
			},
		},
		{ tag: "meta", attrs: { property: "og:image", content: `${siteUrl}/screenshots/og.png` } },
		{ tag: "meta", attrs: { property: "og:image:width", content: "1200" } },
		{ tag: "meta", attrs: { property: "og:image:height", content: "630" } },
		{ tag: "meta", attrs: { name: "twitter:card", content: "summary_large_image" } },
	],
});

/**
 * What this site uses in place of the theme's components: Starlight's own head, because the
 * theme's preloads its code font on every page, and the header from src/components.
 */
const overrides = new Map([
	["virtual:starlight/components/Head", "@astrojs/starlight/components/Head.astro"],
	[
		"virtual:starlight/components/Header",
		fileURLToPath(new URL("./src/components/Header.astro", import.meta.url)),
	],
]);

/**
 * Adds PodNotes' colors, headings, and screenshot styles to every page, after the theme's,
 * and swaps in the overrides.
 * @type {import("astro").AstroIntegration}
 */
const podnotesSite = {
	name: "podnotes-site",
	hooks: {
		"astro:config:setup": ({ injectScript, updateConfig }) => {
			updateConfig({
				vite: {
					plugins: [
						{
							name: "podnotes-components",
							enforce: "pre",
							resolveId: (id) => (overrides.has(id) ? `\0podnotes:${id}` : undefined),
							load: (id) => {
								const file =
									id.startsWith("\0podnotes:") &&
									overrides.get(id.slice("\0podnotes:".length));
								return file
									? `export { default } from ${JSON.stringify(file)};`
									: undefined;
							},
						},
					],
				},
			});
			for (const file of ["palette", "podnotes"]) {
				const css = fileURLToPath(new URL(`./src/styles/${file}.css`, import.meta.url));
				injectScript("page-ssr", `import ${JSON.stringify(css)};`);
			}
		},
	},
};

// The theme's config with PodNotes' Markdown plugins next to its table wrapper.
/** @type {import("astro").AstroUserConfig} */
const config = {
	...theme,
	// The first paint waits for the page alone, not for a second trip to fetch its CSS.
	build: { inlineStylesheets: "always" },
	// Small fonts stay files. As data URLs in the inline CSS they would hold up the first
	// paint of every page, for letters that few pages show.
	vite: {
		build: { assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined) },
	},
	// src/pages/index.astro renders the home page. content/docs/index.md holds the same
	// facts as text for /index.md, llms.txt, and search, and gives way to it.
	prerenderConflictBehavior: "ignore",
	markdown: {
		...theme.markdown,
		processor: satteri({
			mdastPlugins: [renderMermaid],
			hastPlugins: [
				podnotesStackedTables,
				wrapTables,
				podnotesMedia,
				podnotesShortCode,
				podnotesLegacyAnchors,
			],
		}),
	},
	integrations: [...(theme.integrations ?? []), podnotesSite, purgeCss],
};

export default config;
