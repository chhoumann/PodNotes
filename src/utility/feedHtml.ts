import { type Device, withoutPrivateFeedAddresses } from "src/services/privateFeeds";

/**
 * Feed HTML in a document of its own, which runs no script and loads no media, with no
 * private feed address in its text or attributes. `source` is the episode or feed the
 * HTML came from, whose own address counts as one.
 */
export function parseFeedHtml(html: string, source: object, device: Device): HTMLElement {
	const { body } = new DOMParser().parseFromString(html, "text/html");
	// Entities can spell out a private feed address, so redact the decoded text.
	const nodes = [body, ...body.querySelectorAll("*")].flatMap((element) => [
		...element.attributes,
		...element.childNodes,
	]);
	const [, values] = withoutPrivateFeedAddresses(
		[source, nodes.map((node) => node.nodeValue)],
		device,
	);
	nodes.forEach((node, index) => (node.nodeValue = values[index]));
	return body;
}
