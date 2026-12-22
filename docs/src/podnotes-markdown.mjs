// PodNotes' additions to the shared theme's Markdown pipeline, as Sätteri hast
// plugins (see astro.config.mjs).
import { readFileSync } from "node:fs";
import { escape, media } from "./media.mjs";

// Clips play on a loop for readers who allow motion. Readers who prefer reduced
// motion get the poster and the controls. Only the clip the theme shows plays,
// so its twin for the other theme never downloads.
const CLIP_SCRIPT = `<script>{
const still = matchMedia("(prefers-reduced-motion: reduce)");
const clips = document.querySelectorAll("video.pn-clip");
const sync = () => {
	for (const clip of clips) {
		const shown = clip.getClientRects().length > 0;
		clip.controls = still.matches;
		if (!shown || still.matches) clip.pause();
		else clip.play().catch(() => (clip.controls = true));
	}
};
sync();
still.addEventListener("change", sync);
new MutationObserver(sync).observe(document.documentElement, { attributeFilter: ["data-theme"] });
}</script>`;

export const podnotesMedia = {
	name: "podnotes-media",
	element: {
		filter: ["img"],
		async visit(node, ctx) {
			const html = await media(String(node.properties.src ?? ""), node.properties.alt ?? "");
			if (!html) return;
			ctx.replaceNode(node, { type: "raw", value: html });
			ctx.data.podnotesClips ||= html.includes("<video");
		},
	},
	after(root, ctx) {
		if (ctx.data.podnotesClips) ctx.appendChild(root, { type: "raw", value: CLIP_SCRIPT });
	},
};

/**
 * Ids that published links still use: for each page slug, the old ids per
 * heading text, and under "" the ids for the top of the page. Every id stays
 * an empty `<span id>`, so old links such as /transcripts/#creating-a-transcript
 * land on their section, and the page Markdown stays free of them.
 * scripts/legacy-fragments.mjs fails the build when one has no target.
 */
const legacyAnchors = JSON.parse(
	readFileSync(new URL("../legacy-anchors.json", import.meta.url), "utf8"),
);

const spans = (ids) => ({
	type: "raw",
	value: ids.map((id) => `<span id="${escape(id)}"></span>`).join(""),
});

const pageAnchors = (ctx) => legacyAnchors[ctx.data.astro?.frontmatter?.slug];

export const podnotesLegacyAnchors = {
	name: "podnotes-legacy-anchors",
	element: {
		filter: ["h2", "h3", "h4", "h5", "h6"],
		visit(node, ctx) {
			const ids = pageAnchors(ctx)?.[ctx.textContent(node).trim()];
			if (ids) ctx.prependChild(node, spans(ids));
		},
	},
	after(root, ctx) {
		const ids = pageAnchors(ctx)?.[""];
		if (ids) ctx.prependChild(root, spans(ids));
	},
};

/** The element children of a hast node. */
const elements = (node, tag) =>
	(node.children ?? []).filter((child) => child.type === "element" && child.tagName === tag);

/**
 * Labels each cell of a table with three or more columns with its column
 * header, so phones can show each row as a stacked entry instead of scrolling
 * the long "What it does" column out of view (see styles/podnotes.css).
 */
export const podnotesStackedTables = {
	name: "podnotes-stacked-tables",
	element: {
		filter: ["table"],
		visit(node, ctx) {
			const [head] = elements(node, "thead").flatMap((thead) => elements(thead, "tr"));
			const labels = head ? elements(head, "th").map((th) => ctx.textContent(th).trim()) : [];
			if (labels.length < 3) return;
			ctx.setProperty(node, "className", ["pn-stack"]);
			for (const row of elements(node, "tbody").flatMap((tbody) => elements(tbody, "tr"))) {
				for (const [column, cell] of elements(row, "td").entries()) {
					ctx.setProperty(cell, "dataLabel", labels[column] ?? "");
				}
			}
		},
	},
};
