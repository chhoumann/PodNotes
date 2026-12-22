import { type Device, withoutPrivateFeedAddresses } from "src/services/privateFeeds";
import type { Episode } from "src/types/Episode";
import { isCredentialBearingUrl } from "./privateFeedUrl";

/** Elements that start a line of their own, and a line break. */
export const BLOCKS =
	"address, article, aside, blockquote, br, dd, details, div, dl, dt, figcaption, figure, footer, h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, pre, section, table, td, th, ul";

const INVISIBLE = /\p{Default_Ignorable_Code_Point}/u;

/** The body of feed HTML in a document of its own, which runs no script and loads no media. */
export function parseFeedHtml(html: string): HTMLElement {
	const parsed = new DOMParser().parseFromString(html, "text/html");
	// An element named "body" or "attributes" stands in for that property of its document or form.
	const body = Reflect.get(Document.prototype, "body", parsed) as HTMLElement;
	for (const element of body.querySelectorAll(
		"img, button, fieldset, input, object, output, select, textarea",
	)) {
		element.removeAttribute("name");
		element.removeAttribute("id");
	}
	return body;
}

/**
 * Replaces private feed addresses in the text and attributes under `root`. `source` is the
 * episode or feed the HTML came from, whose own address counts as one. Call it once every
 * element that will not be shown is gone, because removing one can join an address's halves.
 */
export function redactFeedHtml(
	root: ParentNode,
	{ feedUrl, podcastName }: Pick<Episode, "feedUrl" | "podcastName">,
	device: Device,
): void {
	const longest = Math.max(
		isCredentialBearingUrl(feedUrl ?? "") ? (feedUrl ?? "").length : 0,
		...[...device.privateAddresses.keys()].map((address) => address.length),
	);
	if (longest === 0) return;
	const redact = (texts: (string | null)[]) =>
		withoutPrivateFeedAddresses([{ feedUrl, podcastName }, texts] as const, device)[1];
	// Entities can spell out an address, so redact the decoded text.
	const nodes = [root, ...root.querySelectorAll("*")].flatMap((parent) => [
		...(parent instanceof Element ? parent.attributes : []),
		...parent.childNodes,
	]);
	const values = redact(nodes.map((node) => node.nodeValue));
	nodes.forEach((node, index) => (node.nodeValue = values[index]));

	// Tags can split an address, and so can the end of a line. A space ends it.
	const words = wordsIn(root);
	const spans: { first: number; last: number; text: string }[] = [];
	words.forEach((word, first) => {
		let text = "";
		for (let last = first; last < words.length; last++) {
			text += words[last].text;
			// Spaces on both sides, so punctuation after the address does not count as part of it.
			spans.push({ first, last, text: ` ${text} ` });
			// Percent-encoding makes an address at most three times as long.
			if (!words[last].endsLine || text.length - word.text.length > 3 * longest) break;
		}
	});
	const redacted = redact(spans.map(({ text }) => text));
	const found: { places: Place[]; text: string }[] = [];
	let next = 0;
	spans.forEach(({ first, last, text }, index) => {
		const replacement = redacted[index] ?? text;
		if (first < next || replacement === text) return;
		next = last + 1;
		let same = 1;
		while (text[same] === replacement[same]) same++;
		found.push({
			places: words
				.slice(first, next)
				.flatMap(({ places }) => places)
				.slice(same - 1),
			text: replacement.slice(same, -1),
		});
	});
	// From the last to the first, so the places before stay true.
	for (const { places, text } of found.reverse()) {
		const [{ node, at }] = places;
		for (const place of places.reverse()) place.node.deleteData(place.at, 1);
		node.insertData(at, text);
	}
}

interface Place {
	readonly node: Text;
	readonly at: number;
}

interface Word {
	text: string;
	readonly places: Place[];
	endsLine: boolean;
}

/** The words a reader sees under `root`, whatever tags and invisible characters they hold. */
function wordsIn(root: ParentNode): Word[] {
	const words: Word[] = [];
	let word: Word | undefined;
	const endLine = () => {
		word = undefined;
		if (words.length > 0) words[words.length - 1].endsLine = true;
	};
	const read = (parent: ParentNode) => {
		for (const node of parent.childNodes) {
			if (node instanceof Text) {
				node.data.split("").forEach((character, at) => {
					if (INVISIBLE.test(character)) return;
					if (/\s/.test(character)) {
						// Plain text shows its own line ends.
						if (character === "\n") endLine();
						word = undefined;
						return;
					}
					if (!word) words.push((word = { text: "", places: [], endsLine: false }));
					word.text += character;
					word.places.push({ node, at });
				});
			} else if (node instanceof Element) {
				const breaks = node.matches(BLOCKS);
				if (breaks) endLine();
				read(node);
				if (breaks) endLine();
			}
		}
	};
	read(root);
	return words;
}
