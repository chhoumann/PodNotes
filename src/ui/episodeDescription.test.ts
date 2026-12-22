// @vitest-environment jsdom
import { screen } from "@testing-library/svelte";
import { App } from "obsidian";
import { afterEach, describe, expect, test } from "vitest";
import type { Device } from "src/services/privateFeeds";
import type { Episode } from "src/types/Episode";
import { NO_DEVICE } from "../../tests/mocks/services";
import { episodeDescription, showDescription } from "./episodeDescription";

const episode: Episode = {
	title: "Episode",
	streamUrl: "https://media.test/a.mp3",
	url: "https://show.test/a",
	description: "",
	content: "",
	podcastName: "Podcast",
	feedUrl: "https://show.test/feed.xml",
};

/** The cleaned notes as HTML, or undefined when the episode has none to show. */
function notes(fields: Partial<Episode>, device: Device = NO_DEVICE): string | undefined {
	const fragment = episodeDescription({ ...episode, ...fields }, device);
	if (!fragment) return undefined;
	const holder = document.createElement("div");
	holder.append(fragment);
	return holder.innerHTML;
}

describe("the notes shown", () => {
	test("are the full content, not the summary", () => {
		expect(notes({ content: "<p>Full</p>", description: "<p>Summary</p>" })).toBe(
			"<p>Full</p>",
		);
	});

	test.each([
		["missing", undefined as unknown as string],
		["empty", ""],
		["an image alone", '<p><img src="https://t.test/cover.png" alt="Cover"></p>'],
		["a zero-width space", "<p>&#8203;</p>"],
	])("are the description when the content is %s", (_name, content) => {
		expect(notes({ content, description: "<p>Summary</p>" })).toBe("<p>Summary</p>");
	});

	test.each([
		["no HTML", ""],
		["whitespace", " \n\t "],
		["an empty paragraph", "<p></p>"],
		["non-breaking spaces and breaks", "<p>&nbsp;</p><br><hr>"],
		["characters that show nothing", "<p>&#8203;&zwnj;&zwj;&shy;&#8288; &#xFE0F;&#xFEFF;</p>"],
		["a tracking pixel", '<img src="https://t.test/p.gif" width="1" height="1">'],
		["an image with alternative text", '<img src="https://t.test/a.png" alt="Cover art">'],
		["a link around a zero-width space", '<a href="https://show.test">&#8203;</a>'],
		["a linked image", '<a href="https://show.test"><img src="https://t.test/a.png"></a>'],
		["a script and a style", "<script>alert(1)</script><style>p { color: red }</style>"],
	])("are none for %s", (_name, html) => {
		expect(notes({ content: html, description: html })).toBeUndefined();
	});

	test("keep the joiners in text that shows", () => {
		const text = "\u{1F469}\u200D\u{1F4BB} \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645";

		expect(notes({ content: `<p>${text}</p>` })).toBe(`<p>${text}</p>`);
	});
});

describe("media and markup", () => {
	test.each([
		"<img src='https://t.test/a.png' alt='Cover'>",
		"<picture><source srcset='https://t.test/a.webp'><img src='https://t.test/a.png'></picture>",
		"<iframe src='https://t.test/embed'>Player</iframe>",
		"<video src='https://t.test/a.mp4'>Video</video>",
		"<audio src='https://t.test/a.mp3'>Audio</audio>",
		"<svg><image href='https://t.test/a.png'/><text>Vector</text></svg>",
		"<object data='https://t.test/a.swf'>Object</object>",
		"<embed src='https://t.test/a.swf'>",
		"<link rel='stylesheet' href='https://t.test/a.css'>",
		"<style>p { background: url(https://t.test/a.png) }</style>",
		"<script>alert(1)</script>",
		"<input type='image' src='https://t.test/a.png'>",
		"<button>Subscribe</button>",
	])("removes %s with what it holds", (html) => {
		expect(notes({ content: `<p>Before ${html}after</p>` })).toBe("<p>Before after</p>");
	});

	test("removes the paragraph an image leaves empty, and no other", () => {
		expect(
			notes({
				content: '<p><img src="https://t.test/a.png"></p><p>Text</p><p></p><p>End</p>',
			}),
		).toBe("<p>Text</p><p></p><p>End</p>");
	});

	// jsdom gives a form no such names, so the e2e test covers those.
	test("shows notes whose images take the name of the document's body", () => {
		expect(notes({ content: '<img name="body"><img name="body">Text' })).toBe("Text");
	});

	test.each([
		'<p> <img src="https://t.test/a.png"> </p>',
		'<p><img src="https://t.test/a.png"><br></p>',
		'<p>&nbsp;<img src="https://t.test/a.png">&#8203;</p>',
		'<p><a href="https://show.test"><img src="https://t.test/a.png"></a></p>',
		'<p><a href="https://show.test"> <img src="https://t.test/a.png"></a><br></p>',
		'<p><a href="https://show.test"></a></p>',
		'<figure><a href="https://show.test"><img src="https://t.test/a.png"></a></figure>',
		'<figure><p><img src="https://t.test/a.png"></p></figure>',
		'<figure><a href="https://show.test"><p><img src="https://t.test/a.png"></p></a> </figure>',
	])("leaves no gap for %s", (html) => {
		expect(notes({ content: `<p>One</p>${html}<p>&nbsp;</p><p>Two</p>` })).toBe(
			"<p>One</p><p>&nbsp;</p><p>Two</p>",
		);
	});

	test("keeps what stands beside an image in its paragraph", () => {
		expect(
			notes({
				content:
					'<p><a href="https://a.test"><img src="https://t.test/a.png"></a><br>Art by <i>Mo</i></p>',
			}),
		).toBe("<p><br>Art by <i>Mo</i></p>");
	});

	test("removes every attribute but a safe link's address", () => {
		expect(
			notes({
				content:
					'<div style="color: #000; background: url(https://t.test/p.gif)" class="internal-link" id="app" background="https://t.test/p.gif" onclick="alert(1)" aria-label="Tip"><font color="black">Text</font> <a href="https://show.test/a?b=1#c" class="internal-link" data-href="Note" style="color: #000" ping="https://t.test">link</a></div>',
			}),
		).toBe(
			'<div><font>Text</font> <a href="https://show.test/a?b=1#c" target="_blank" rel="noopener noreferrer">link</a></div>',
		);
	});
});

describe("links", () => {
	test.each([
		"http://show.test/a",
		"https://show.test/a",
		"HTTPS://show.test/a",
		"mailto:a@b.test",
	])("keeps %s, opened outside the note", (href) => {
		expect(notes({ content: `<a href="${href}">site</a>` })).toBe(
			`<a href="${href}" target="_blank" rel="noopener noreferrer">site</a>`,
		);
	});

	test.each([
		"obsidian://open?vault=dev",
		"javascript:alert(1)",
		" java&#10;script:alert(1)",
		"data:text/html,hi",
		"file:///etc/passwd",
		"app://obsidian.md/index.html",
		"//show.test/a",
		"/a",
		"#top",
		"",
	])("turns a link to %s into its text", (href) => {
		expect(notes({ content: `<p>Go <a href="${href}"><b>there</b></a> now</p>` })).toBe(
			"<p>Go <b>there</b> now</p>",
		);
	});

	test("unwraps a link that shows nothing", () => {
		expect(notes({ content: '<p>Text<a href="https://show.test">&#8203;</a></p>' })).toBe(
			"<p>Text\u200B</p>",
		);
	});

	test("leaves no address on an element that is not a link", () => {
		expect(notes({ content: '<map>Map<area href="javascript:alert(1)"></map>' })).not.toContain(
			"javascript",
		);
	});
});

describe("a private feed's address", () => {
	const address = "https://priv3.supercast.com/feeds/s3cret";
	const device: Device = {
		...NO_DEVICE,
		privateAddresses: new Map([[address, "podnotes-private-feed:Paid"]]),
	};
	const encoded = address.replaceAll(":", "&#58;").replaceAll("/", "&#x2F;");
	const [one, two] = [address.slice(0, 20), address.slice(20)];
	const PLACEHOLDER = "podnotes-private-feed:Paid";
	const twice = address.replaceAll(":", "&amp;#58;").replaceAll("/", "&amp;#x2F;");

	test.each([
		["plain", address],
		["entity-encoded", encoded],
		["twice-encoded", twice],
	])("written %s, is redacted from text", (_name, spelled) => {
		expect(notes({ content: `<p>Your feed: ${spelled}. Enjoy</p>` }, device)).toBe(
			"<p>Your feed: podnotes-private-feed:Paid. Enjoy</p>",
		);
	});

	test.each([
		["plain", address],
		["entity-encoded", encoded],
	])("written %s, is no link", (_name, spelled) => {
		expect(notes({ content: `<p><a href="${spelled}">Your feed</a></p>` }, device)).toBe(
			"<p>Your feed</p>",
		);
	});

	test.each([
		[
			"a tag",
			`<p>Your <i>feed</i>: ${address.replace("s3cret", "<b>s3cret</b>")}. Enjoy</p><p><b>End</b></p>`,
			"<p>Your <i>feed</i>: podnotes-private-feed:Paid.<b></b> Enjoy</p><p><b>End</b></p>",
		],
		[
			"a break opportunity",
			`<p>Your feed: ${address.replace("/feeds", "<wbr>/feeds")}. Enjoy</p><p><b>End</b></p>`,
			"<p>Your feed: podnotes-private-feed:Paid.<wbr> Enjoy</p><p><b>End</b></p>",
		],
		[
			"a comment",
			`<p>Your feed: ${address.replace("s3cret", "s3<!-- -->cret")}. Enjoy</p><p><b>End</b></p>`,
			"<p>Your feed: podnotes-private-feed:Paid.<!-- --> Enjoy</p><p><b>End</b></p>",
		],
	])("split by %s, is redacted where it stands", (_name, content, expected) => {
		expect(notes({ content }, device)).toBe(expected);
	});

	test.each([
		["a style", "<style>x</style>"],
		["a script", "<script>x</script>"],
		["an iframe", "<iframe>x</iframe>"],
		["a button", "<button>x</button>"],
		["a template", "<template>x</template>"],
		["a title", "<title>x</title>"],
		["a list of suggestions", "<datalist><option>x</option></datalist>"],
		["a closed dialog", "<dialog>x</dialog>"],
		["an element only the sanitizer removes", "<xmp>x</xmp>"],
	])("whose halves %s stood between, is redacted alone", (_name, between) => {
		expect(
			notes(
				{
					content: `<div>See <b>us</b><br><i>${one}</i>${between}<i>${two}</i><br>Next</div>`,
				},
				device,
			),
		).toBe("<div>See <b>us</b><br><i>podnotes-private-feed:Paid</i><i></i><br>Next</div>");
	});

	test("is redacted without a paragraph of its own, whatever follows it", () => {
		expect(
			notes({ content: `<span>${one}</span><span>${two}</span><p>Next</p>` }, device),
		).toBe("<span>podnotes-private-feed:Paid</span><span></span><p>Next</p>");
	});

	test.each([
		["a line break", `<p>${one}<br>${two}</p>`, `<p>${PLACEHOLDER}<br></p>`],
		[
			"a line break, with more after it",
			`<p>${one}<br>${two}<br>Next</p>`,
			`<p>${PLACEHOLDER}<br><br>Next</p>`,
		],
		[
			"a line break and the source's own",
			`<p>${one}<br>\n\t${two}</p>`,
			`<p>${PLACEHOLDER}<br>\n\t</p>`,
		],
		[
			"blocks",
			`<div>${one}</div>\n<div>${two}</div>\n<p>Next</p>`,
			`<div>${PLACEHOLDER}</div>\n<div></div>\n<p>Next</p>`,
		],
		[
			"three lines",
			`<p>${one}<br>${two.slice(0, 5)}<br>${two.slice(5)} now</p>`,
			`<p>${PLACEHOLDER}<br><br> now</p>`,
		],
		[
			"a zero-width space",
			`<p>${address.replace("s3cret", "s3&#8203;cret")}</p>`,
			`<p>${PLACEHOLDER}\u200B</p>`,
		],
		["a line end of plain text", `Feed: ${one}\n${two}\nNext`, `Feed: ${PLACEHOLDER}\n\nNext`],
	])("split by %s, is redacted", (_name, content, expected) => {
		expect(notes({ content }, device)).toBe(expected);
	});

	test.each([
		["another scheme", "feed://priv3.supercast.com/<b>feeds/s3cret</b>"],
		["no scheme", "priv3.supercast.com/<b>feeds/s3cret</b>"],
		["capitals", "HTTPS://PRIV3.supercast.com/<b>feeds/s3cret</b>"],
		["its default port", "https://priv3.supercast.com:443/<b>feeds/s3cret</b>"],
		["a dot after the host", "https://priv3.supercast.com./<b>feeds/s3cret</b>"],
		[
			"entities encoded twice",
			"https&amp;#58;//priv3.supercast.com/<b>feeds&amp;#x2F;s3cret</b>",
		],
	])("split and written with %s, is redacted", (_name, spelled) => {
		const shown = notes({ content: `<p>See ${spelled} now</p>` }, device);

		expect(shown).toBe(`<p>See ${PLACEHOLDER}<b></b> now</p>`);
	});

	test("split and percent-encoded in another address, is redacted there", () => {
		const encodedAddress = encodeURIComponent(address).replace("s3cret", "<b>s3cret</b>");

		expect(notes({ content: `<p>https://a.test/?u=${encodedAddress}</p>` }, device)).toBe(
			`<p>https://a.test/?u=${encodeURIComponent(PLACEHOLDER)}<b></b></p>`,
		);
	});

	test.each([
		"https://priv3.supercast.com/feeds/s3cret-public and <b>more</b>",
		"https://priv3.supercast.com/<b>feeds/s3cret-public</b>",
		"https://<b>not-priv3</b>.supercast.com/feeds/s3cret",
	])("leaves %s, which only looks like it", (text) => {
		expect(notes({ content: `<p>${text}</p>` }, device)).toBe(`<p>${text}</p>`);
	});

	test("in a long list of single words, is found without holding up the menu", () => {
		const words = "<li>word</li>".repeat(5_000);
		const content = `<ul>${words}<li>${one}</li><li>${two}</li></ul>`;

		expect(notes({ content }, device)).toContain(`<li>${PLACEHOLDER}</li><li></li>`);
	}, 5_000);

	test("keeps its placeholder whole when both end in the same letter", () => {
		const feedUrl = "https://show.test/feed.xml?auth=s3cret&format=xml";
		const content = "<p>https://show.test/<b>feed.xml?auth=s3cret&amp;format=xml</b> now</p>";

		expect(notes({ feedUrl, podcastName: "Level", content })).toBe(
			"<p>podnotes-private-feed:Level<b></b> now</p>",
		);
	});

	test("written twice, is redacted twice", () => {
		const split = address.replace("s3cret", "<b>s3cret</b>");

		expect(notes({ content: `<p>${split} or<br>${split} now</p>` }, device)).toBe(
			"<p>podnotes-private-feed:Paid<b></b> or<br>podnotes-private-feed:Paid<b></b> now</p>",
		);
	});

	test("leaves the markup and links around it as they are", () => {
		const content = `<p><a href="https://a.test">Site</a>: ${address.replace("s3cret", "<b>s3cret</b>")}, <a href="https://b.test">more</a></p>`;

		expect(notes({ content }, device)).toBe(
			'<p><a href="https://a.test" target="_blank" rel="noopener noreferrer">Site</a>: podnotes-private-feed:Paid,<b></b> <a href="https://b.test" target="_blank" rel="noopener noreferrer">more</a></p>',
		);
	});

	test("does not bring a script's or a style's source into the notes", () => {
		const content = `<div>Feed: ${address.replace("s3cret", "<b>s3cret</b>")} <script>alert(1)</script><style>p { color: red }</style></div>`;

		expect(notes({ content }, device)).toBe(
			"<div>Feed: podnotes-private-feed:Paid<b></b> </div>",
		);
	});

	test("is redacted when only the episode names it", () => {
		const feedUrl = "https://show.test/feed.xml?auth=s3cret";
		expect(notes({ feedUrl, content: `<p>Feed ${feedUrl}</p>` })).not.toContain("s3cret");
	});
});

describe("the modal", () => {
	afterEach(() => document.body.replaceChildren());

	function show(fields: Partial<Episode>): HTMLElement {
		showDescription(new App(), { ...episode, ...fields }, NO_DEVICE);
		return document.querySelector(".pn-description .markdown-rendered")!;
	}

	test("shows the notes under the episode's title, on a body the keyboard can scroll", () => {
		const body = show({ title: "Episode <b>1</b>", content: "<p>Notes</p>" });

		expect(screen.getByText("Episode <b>1</b>")).toBeInTheDocument();
		expect(body.innerHTML).toBe("<p>Notes</p>");
		expect(body.tabIndex).toBe(0);
	});

	test("keeps the line breaks of plain text, with its entities decoded", () => {
		const body = show({ description: "Rock &amp; roll\n\n1. Intro\n2. Outro\n" });

		expect(body).toHaveClass("is-plain");
		expect(body.textContent).toBe("Rock & roll\n\n1. Intro\n2. Outro");
	});

	test("keeps the line breaks of text whose only HTML is inline", () => {
		expect(show({ description: 'One\nTwo <a href="https://a.test">a</a>' })).toHaveClass(
			"is-plain",
		);
	});

	test.each([
		"<p>One\nline</p>",
		"One\nline<br>Two",
		"<ul>\n<li>One</li>\n</ul>",
		"<h2>One</h2>\n\n<h2>Two</h2>",
		"<h6>One</h6>\n\nTwo",
		"<blockquote>One</blockquote>\n\nTwo",
		"<pre>One</pre>\n\nTwo",
		"One\n\n<hr>\n\nTwo",
		"<table><tr><td>One</td></tr></table>\n\nTwo",
		"<dl>\n<dt>One</dt>\n<dd>Two</dd>\n</dl>",
		"<section>One</section>\n\n<section>Two</section>",
	])("leaves the source's line breaks out of %j", (content) => {
		expect(show({ content })).not.toHaveClass("is-plain");
	});

	test("does not open without notes", () => {
		showDescription(new App(), { ...episode, content: "<p></p>" }, NO_DEVICE);

		expect(document.body).toBeEmptyDOMElement();
	});
});
