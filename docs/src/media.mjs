// The markup for a screenshot or a clip, shared by the Markdown pages
// (podnotes-markdown.mjs) and the landing page (components/Shot.astro).
import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

// Astro runs this from the docs package root.
const publicDir = path.resolve("public");

export const escape = (text) =>
	String(text)
		.replaceAll("&", "&amp;")
		.replaceAll('"', "&quot;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");

/** The screenshots are captured at 2x, so they display at half their pixel size. */
async function displaySize(file) {
	const { width = 0, height = 0 } = await sharp(publicDir + file).metadata();
	return { width: width / 2, height: height / 2 };
}

const twin = (file, suffix) => file.replace(/(\.\w+)$/, `${suffix}$1`);

/**
 * `![alt](/screenshots/<name>.webp)` becomes a light and a dark `<picture>`,
 * each with its `<name>-phone.webp` crop for narrow screens when one exists,
 * and the reader's theme shows one of them. `phone` names another crop. `![alt](/videos/<name>.mp4)`
 * becomes a muted clip that plays when selected, with its `<name>.webp` poster and dark twin.
 * `first` marks a page's first screenshot, often the largest thing in sight. It stays lazy, so
 * the twin the reader does not see is never fetched.
 */
export async function media(src, alt, phone = twin(src, "-phone"), first = false) {
	if (src.startsWith("/screenshots/") && src.endsWith(".webp")) {
		const { width, height } = await displaySize(src);
		// Sidebar-width shots display smaller, so they do not tower over the text.
		// Whole phone screens get the outline of a phone.
		const phoneScreen = src.startsWith("/screenshots/phone-");
		const kind = `pn-shot${width <= 480 ? " narrow" : ""}${phoneScreen ? " phone" : ""}`;
		const phoneSize = existsSync(publicDir + phone) ? await displaySize(phone) : undefined;
		const priority = first ? ' fetchpriority="high"' : "";
		const picture = (suffix, hidden) => {
			const source = phoneSize
				? `<source media="(max-width: 40rem)" srcset="${twin(phone, suffix)}" width="${phoneSize.width}" height="${phoneSize.height}">`
				: "";
			return `<picture${hidden}>${source}<img src="${twin(src, suffix)}" alt="${escape(alt)}" width="${width}" height="${height}" loading="lazy"${priority} decoding="async" class="${kind}"></picture>`;
		};
		if (!existsSync(publicDir + twin(src, "-dark"))) return picture("", "");
		return (
			picture("", ' class="dark:sl-hidden"') + picture("-dark", ' class="light:sl-hidden"')
		);
	}
	if (src.startsWith("/videos/") && src.endsWith(".mp4")) {
		const base = src.slice(0, -".mp4".length);
		const { width, height } = await displaySize(`${base}.webp`);
		const kind = `pn-clip${width <= 480 ? " narrow phone" : ""}`;
		// Without podnotes-markdown.mjs' script, a reader gets the controls. A poster attribute
		// would load at once in both themes, so the script sets it.
		const video = (file, hidden) =>
			`<span class="${kind}${hidden}"><video src="${file}.mp4" data-poster="${file}.webp" width="${width}" height="${height}" aria-label="${escape(alt)}" muted loop playsinline preload="none" controls></video><button type="button" hidden aria-label="Play the clip"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6l11-6.8Z"/></svg></button></span>`;
		if (!existsSync(`${publicDir}${base}-dark.mp4`)) return video(base, "");
		return video(base, " dark:sl-hidden") + video(`${base}-dark`, " light:sl-hidden");
	}
	return undefined;
}
