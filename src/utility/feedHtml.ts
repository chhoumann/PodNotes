import { type Device, withoutPrivateFeedAddresses } from "src/services/privateFeeds";
import type { Episode } from "src/types/Episode";
import { escapeRegExp } from "./escapeRegExp";
import { isCredentialBearingUrl, privateFeedPlaceholder } from "./privateFeedUrl";

const SPACING = /[\s\p{Default_Ignorable_Code_Point}]/u;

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
	// Entities can spell out an address, so redact the decoded text.
	const nodes = [root, ...root.querySelectorAll("*")].flatMap((parent) => [
		...(parent instanceof Element ? parent.attributes : []),
		...parent.childNodes,
	]);
	const [, values] = withoutPrivateFeedAddresses(
		[{ feedUrl, podcastName }, nodes.map((node) => node.nodeValue)] as const,
		device,
	);
	nodes.forEach((node, index) => (node.nodeValue = values[index]));

	const known = new Map(device.privateAddresses);
	if (feedUrl && !known.has(feedUrl) && isCredentialBearingUrl(feedUrl))
		known.set(feedUrl, privateFeedPlaceholder(podcastName));
	if (known.size > 0) redactSplitAddresses(root, known);
}

/**
 * Replaces each `known` address that tags, line breaks or spaces split, which no single text
 * node holds. The text is searched without its spacing, and only the address's own characters
 * change. An address in one piece was judged with what follows it, and is left alone here.
 */
function redactSplitAddresses(root: ParentNode, known: ReadonlyMap<string, string>): void {
	let text = "";
	const places: { node: Text; at: number }[] = [];
	const walker = activeDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	while (walker.nextNode()) {
		const node = walker.currentNode as Text;
		for (let at = 0; at < node.length; at++) {
			if (SPACING.test(node.data[at])) continue;
			text += node.data[at];
			places.push({ node, at });
		}
	}
	const placeholders = new Map<string, string>();
	for (const [url, placeholder] of known)
		placeholders.set(url.replace(/^https?:\/\/|#.*$/gi, "").toLowerCase(), placeholder);
	const addresses = [...placeholders.keys()].sort((a, b) => b.length - a.length);
	const pattern = `(?:(?:https?|feed|podcast):[\\\\/]+)?(${addresses.map(escapeRegExp).join("|")})`;
	// From the last to the first, so the places before stay true.
	for (const match of [...text.matchAll(new RegExp(pattern, "gi"))].reverse()) {
		const found = places.slice(match.index, match.index + match[0].length);
		const [first] = found;
		const last = found[found.length - 1];
		if (first.node === last.node && last.at - first.at === found.length - 1) continue;
		for (const { node, at } of found.reverse()) node.deleteData(at, 1);
		first.node.insertData(first.at, placeholders.get(match[1].toLowerCase()) ?? "");
	}
}
