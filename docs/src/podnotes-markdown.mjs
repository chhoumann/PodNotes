// PodNotes' additions to the shared theme's Markdown pipeline, as Sätteri hast
// plugins (see astro.config.mjs).
import { readFileSync } from "node:fs";
import { escape, media } from "./media.mjs";

// A clip shows its poster and a play button, and loops once a reader starts it.
// The poster loads as the clip comes near, which a clip hidden by the theme never does.
const CLIP_SCRIPT = `<script>
const posters = new IntersectionObserver((entries) => {
	for (const { isIntersecting, target } of entries) {
		if (!isIntersecting) continue;
		target.poster = target.dataset.poster;
		posters.unobserve(target);
	}
}, { rootMargin: "50%" });
for (const clip of document.querySelectorAll(".pn-clip")) {
	const video = clip.querySelector("video");
	const button = clip.querySelector("button");
	video.controls = false;
	posters.observe(video);
	button.hidden = false;
	button.addEventListener("click", () => video.play());
	video.addEventListener("click", () => video.pause());
	video.addEventListener("play", () => clip.classList.add("is-playing"));
	video.addEventListener("pause", () => clip.classList.remove("is-playing"));
}
</script>`;

/** Keeps a short piece of code, such as `faster-whisper`, on one line. */
export const podnotesShortCode = {
	name: "podnotes-short-code",
	element: {
		filter: ["code"],
		visit(node, ctx) {
			if (ctx.textContent(node).length <= 28)
				ctx.setProperty(node, "className", ["pn-short"]);
		},
	},
};

export const podnotesMedia = {
	name: "podnotes-media",
	element: {
		filter: ["img"],
		async visit(node, ctx) {
			const src = String(node.properties.src ?? "");
			const first = src.startsWith("/screenshots/") && !ctx.data.podnotesShots;
			ctx.data.podnotesShots ||= first;
			const html = await media(src, node.properties.alt ?? "", undefined, first);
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
