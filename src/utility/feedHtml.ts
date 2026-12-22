import { type Device, withoutPrivateFeedAddresses } from "src/services/privateFeeds";
import type { Episode } from "src/types/Episode";

/**
 * Feed HTML in a document of its own, which runs no script and loads no media, with no
 * private feed address in its text or attributes. `source` is the episode or feed the
 * HTML came from, whose own address counts as one.
 */
export function parseFeedHtml(
	html: string,
	{ feedUrl, podcastName }: Pick<Episode, "feedUrl" | "podcastName">,
	device: Device,
): HTMLElement {
	const redact = <T>(value: T): T =>
		withoutPrivateFeedAddresses([{ feedUrl, podcastName }, value] as const, device)[1];
	const parsed = new DOMParser().parseFromString(html, "text/html");
	// An element named "body" or "attributes" stands in for that property of its document or form.
	const body = Reflect.get(Document.prototype, "body", parsed) as HTMLElement;
	for (const element of body.querySelectorAll(
		"img, button, fieldset, input, object, output, select, textarea",
	)) {
		element.removeAttribute("name");
		element.removeAttribute("id");
	}
	const elements = [body, ...body.querySelectorAll("*")];
	// Entities can spell out a private feed address, so redact the decoded text.
	const nodes = elements.flatMap((element) => [...element.attributes, ...element.childNodes]);
	const values = redact(nodes.map((node) => node.nodeValue));
	nodes.forEach((node, index) => (node.nodeValue = values[index]));
	// Markup can split an address. The innermost element that holds all of it becomes plain text.
	for (const element of elements.reverse()) {
		const text = element.textContent;
		const redacted = redact(text);
		if (redacted !== text) element.textContent = redacted;
	}
	return body;
}
