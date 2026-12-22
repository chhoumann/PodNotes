// @ts-check
import { fileURLToPath } from "node:url";
import { satteri } from "@astrojs/markdown-satteri";
import { createObsidianDocsConfig } from "./src/obsidian-guide-theme/config/createObsidianDocsConfig.ts";
import { renderMermaid } from "./src/obsidian-guide-theme/lib/mermaid.ts";
import { wrapTables } from "./src/obsidian-guide-theme/lib/wrap-tables.ts";
import {
	podnotesLegacyAnchors,
	podnotesMedia,
	podnotesStackedTables,
} from "./src/podnotes-markdown.mjs";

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
			items: ["index", "getting-started", "mobile", "upgrade"],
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
		{ label: "Your library", items: ["sync", "save-problems", "import_export"] },
		{ label: "Automate", items: ["QuickAdd", "api"] },
		{ label: "Reference", items: ["commands", "settings", "templates"] },
		{ label: "Help", items: ["faq"] },
	],
	head: [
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

/** Adds PodNotes' colors, headings, and screenshot styles to every page, after the theme's. */
const podnotesStyles = {
	name: "podnotes-styles",
	hooks: {
		/** @param {{ injectScript: (stage: "page-ssr", content: string) => void }} options */
		"astro:config:setup": ({ injectScript }) => {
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
	// src/pages/index.astro renders the home page. content/docs/index.md holds the same
	// facts as text for /index.md, llms.txt, and search, and gives way to it.
	prerenderConflictBehavior: "ignore",
	markdown: {
		...theme.markdown,
		processor: satteri({
			mdastPlugins: [renderMermaid],
			hastPlugins: [podnotesStackedTables, wrapTables, podnotesMedia, podnotesLegacyAnchors],
		}),
	},
	integrations: [...(theme.integrations ?? []), podnotesStyles],
};

export default config;
