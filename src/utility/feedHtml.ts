import { type Device, withoutPrivateFeedAddresses } from "src/services/privateFeeds";
import type { Episode } from "src/types/Episode";

/** Elements that start a line of their own, and a line break. */
export const BLOCKS =
	"address, article, aside, blockquote, br, dd, details, div, dl, dt, figcaption, figure, footer, h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, pre, section, table, td, th, ul";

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
	const redact = <T>(value: T): T =>
		withoutPrivateFeedAddresses([{ feedUrl, podcastName }, value] as const, device)[1];
	// Entities can spell out an address, so redact the decoded text.
	const nodes = [root, ...root.querySelectorAll("*")].flatMap((parent) => [
		...(parent instanceof Element ? parent.attributes : []),
		...parent.childNodes,
	]);
	const values = redact(nodes.map((node) => node.nodeValue));
	nodes.forEach((node, index) => (node.nodeValue = values[index]));

	// Markup can split an address within a line, or over two.
	const lines: Text[][] = [[]];
	const read = (parent: ParentNode) => {
		for (const node of parent.childNodes) {
			if (node instanceof Text) lines[lines.length - 1].push(node);
			if (!(node instanceof Element)) continue;
			const breaks = node.matches(BLOCKS);
			if (breaks) lines.push([]);
			read(node);
			if (breaks) lines.push([]);
		}
	};
	read(root);
	const written = lines.filter((line) => line.length > 0);
	const pairs = written.slice(1).map((line, index) => [...written[index], ...line]);
	for (const runs of [written, pairs]) {
		const texts = runs.map(textOf);
		redact(texts).forEach((redacted, index) => {
			// The run before may have changed the line this one starts with.
			if (redacted !== texts[index]) setText(runs[index], redact(textOf(runs[index])));
		});
	}
}

function textOf(nodes: Text[]): string {
	return nodes.map((node) => node.data).join("");
}

/** Makes `nodes` spell `text` together. Only the nodes that hold a changed part change. */
function setText(nodes: Text[], text: string): void {
	const old = textOf(nodes);
	const shorter = Math.min(old.length, text.length);
	let start = 0;
	while (start < shorter && old[start] === text[start]) start++;
	let same = 0;
	while (same < shorter - start && old[old.length - 1 - same] === text[text.length - 1 - same])
		same++;
	// A word that only ends alike is a changed word, and stays whole.
	while (same > 0 && /\w/.test(text[text.length - same])) same--;
	const end = old.length - same;
	let from = 0;
	for (const node of nodes) {
		const { data } = node;
		const to = from + data.length;
		node.data =
			data.slice(0, Math.max(0, start - from)) +
			(from <= start && start < to ? text.slice(start, text.length - same) : "") +
			data.slice(Math.max(0, end - from));
		from = to;
	}
}
