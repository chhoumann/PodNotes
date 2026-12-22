import { type App, Modal, sanitizeHTMLToDom } from "obsidian";
import type { Device } from "src/services/privateFeeds";
import type { Episode } from "src/types/Episode";
import checkStringIsUrl from "src/utility/checkStringIsUrl";
import { parseFeedHtml, redactFeedHtml } from "src/utility/feedHtml";

/** Media, controls, and what a browser never shows, such as a title in the body. */
const EMBEDDED =
	"img, picture, iframe, video, audio, source, svg, math, canvas, object, embed, link, script, style, noscript, template, title, datalist, dialog, rp, noembed, noframes, input, button, select, textarea";

/** Elements that break lines themselves. Text without any is plain, and its own line breaks count. */
const BLOCKS =
	"address, article, aside, blockquote, br, dd, details, div, dl, dt, figcaption, figure, footer, h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, pre, section, table, ul";

/** A character that shows. Feeds send paragraphs that hold only a zero-width space. */
const VISIBLE = /[^\s\p{Default_Ignorable_Code_Point}]/u;

/**
 * The episode's show notes as safe DOM, or undefined when no text is left of them. Obsidian's
 * sanitizer keeps images, iframes, inline styles and links of any scheme, so none of those
 * may reach it or outlast it.
 */
export function episodeDescription(episode: Episode, device: Device): DocumentFragment | undefined {
	for (const html of [episode.content, episode.description]) {
		if (!html?.trim()) continue;
		const body = parseFeedHtml(html.trim());
		const embedded = [...body.querySelectorAll(EMBEDDED)];
		// A paragraph that held only an image or an empty link would leave a gap.
		const holders = [...embedded, ...body.querySelectorAll("a")].flatMap((element) => [
			element.closest("p"),
			element.closest("figure"),
		]);
		for (const element of embedded) element.remove();
		for (const holder of holders)
			if (holder && !VISIBLE.test(holder.textContent ?? "")) holder.remove();
		const notes = sanitizeHTMLToDom(body.innerHTML);
		redactFeedHtml(notes, episode, device);
		if (!VISIBLE.test(notes.textContent ?? "")) continue;
		for (const element of notes.querySelectorAll("*")) {
			const href = element.getAttribute("href") ?? "";
			for (const name of element.getAttributeNames()) element.removeAttribute(name);
			if (element.tagName !== "A") continue;
			const protocol = checkStringIsUrl(href)?.protocol ?? "";
			if (/^(https?|mailto):$/.test(protocol) && VISIBLE.test(element.textContent ?? "")) {
				element.setAttribute("href", href);
				element.setAttribute("target", "_blank");
				element.setAttribute("rel", "noopener noreferrer");
			} else {
				element.replaceWith(...element.childNodes);
			}
		}
		return notes;
	}
	return undefined;
}

export function showDescription(app: App, episode: Episode, device: Device): void {
	const notes = episodeDescription(episode, device);
	if (!notes) return;
	const modal = new Modal(app);
	modal.modalEl.classList.add("mod-scrollable-content", "pn-description");
	modal.titleEl.setText(episode.title);
	const { contentEl } = modal;
	contentEl.classList.add("markdown-rendered");
	contentEl.classList.toggle("is-plain", !notes.querySelector(BLOCKS));
	// Obsidian focuses the first tab stop, so the arrow keys scroll the notes.
	contentEl.tabIndex = 0;
	contentEl.append(notes);
	modal.open();
}
