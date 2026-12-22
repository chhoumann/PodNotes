import { type App, Modal, sanitizeHTMLToDom } from "obsidian";
import type { Device } from "src/services/privateFeeds";
import type { Episode } from "src/types/Episode";
import checkStringIsUrl from "src/utility/checkStringIsUrl";
import { parseFeedHtml } from "src/utility/feedHtml";

const EMBEDDED =
	"img, picture, iframe, video, audio, source, svg, math, canvas, object, embed, link, script, style, noscript, template, input, button, select, textarea";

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
		const body = parseFeedHtml(html.trim(), episode, device);
		for (const element of body.querySelectorAll(EMBEDDED)) {
			const holder = element.parentElement;
			element.remove();
			// An image's own paragraph would leave a gap.
			if (holder?.matches("p:empty")) holder.remove();
		}
		const notes = sanitizeHTMLToDom(body.innerHTML);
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
