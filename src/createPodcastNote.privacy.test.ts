// @vitest-environment jsdom
import { SecretStorage, TFile } from "obsidian";
import { expect, test } from "vitest";
import { DEFAULT_SETTINGS } from "./constants";
import { createPodcastNoteFileIfNotExists, type NoteHost } from "./createPodcastNote";
import { FeedUrlRepository } from "./services/FeedUrlRepository";
import FeedDocumentParser from "./parser/feedDocumentParser";
import { privateFeedAddresses } from "./services/privateFeeds";
import * as engines from "./TemplateEngine";
import type { Chapter } from "./types/Chapter";
import type { Episode } from "./types/Episode";
import type { PodcastFeed } from "./types/PodcastFeed";
import buildResumeLink from "./utility/buildEpisodeResumeLink";
import { formatEpisodeTimestamp as formatTimestamp } from "./utility/formatEpisodeTimestamp";

/** The plugin `noteVault` describes. Notes and links take this device from it, as main.ts builds it. */
let plugin: NoteHost;
const device = () => plugin.device();
const NoteTemplateEngine = (
	template: string,
	episode: Episode,
	{ chapters }: { chapters?: Chapter[] } = {},
) =>
	engines.NoteTemplateEngine(template, episode, {
		device: device(),
		settings: plugin.settings,
		chapters,
	}).text;
const TranscriptTemplateEngine = (template: string, episode: Episode, transcription: string) =>
	engines.TranscriptTemplateEngine(template, episode, transcription, device()).text;
const FeedNoteTemplateEngine = (template: string, feed: PodcastFeed) =>
	engines.FeedNoteTemplateEngine(template, feed, device()).text;
const FeedFilePathTemplateEngine = (template: string, feed: PodcastFeed) =>
	engines.FeedFilePathTemplateEngine(template, feed, device()).text;
const buildEpisodeResumeLink = (episode: Episode) => buildResumeLink(episode, device());
const formatEpisodeTimestamp = (
	episode: Episode,
	seconds: number,
	format: string,
	linkify: boolean,
	end?: number,
) => formatTimestamp(episode, seconds, format, linkify, device(), end);

const address = "https://private.example.com/rss?auth=NOTE_SENTINEL";
const placeholder = "podnotes-private-feed:Paid";
const episode: Episode = {
	title: "Private episode",
	podcastName: "Paid",
	feedUrl: address,
	guid: "episode-1",
	url: "https://private.example.com/episode?token=EPISODE_TOKEN",
	streamUrl: "https://private.example.com/audio.mp3?token=MEDIA_SIGNATURE",
	description: `Your feed: ${address}.`,
	content: "",
};

function noteVault(subscribed: boolean, artworkUrl = "") {
	const written: Array<{ path: string; content: string }> = [];
	const feedUrls = new FeedUrlRepository(new SecretStorage());
	const urlSecretId = feedUrls.store(address);
	plugin = {
		settings: {
			...structuredClone(DEFAULT_SETTINGS),
			savedFeeds: subscribed
				? { Paid: { title: "Paid", url: placeholder, urlSecretId, artworkUrl } }
				: {},
		},
		app: {
			vault: {
				getAbstractFileByPath: () => null,
				getFileByPath: () => null,
				getMarkdownFiles: () => [],
				getRoot: () => null,
				createFolder: async () => {},
				create: async (path: string, content: string) => {
					written.push({ path, content });
					return Object.assign(new TFile(), { path });
				},
			},
			metadataCache: { getFileCache: () => null },
		},
		device: () => ({
			privateAddresses: privateFeedAddresses(plugin.settings.savedFeeds, feedUrls),
			downloaded: () => undefined,
		}),
	} as unknown as NoteHost;
	return written;
}

test.each([
	address,
	"https://private.example.com./rss?auth=NOTE_SENTINEL",
	"https:\\\\private.example.com/rss?auth=NOTE_SENTINEL",
])("a newly written note redacts a subscribed feed quoted as %s", async (quoted) => {
	const written = noteVault(true);
	await createPodcastNoteFileIfNotExists(plugin, {
		...episode,
		feedUrl: placeholder,
		description: `Your feed: ${quoted}.`,
	});
	expect(written).toHaveLength(1);
	expect(written[0].content).toContain("Your feed: podnotes-private-feed:Paid.");
	expect(written[0].content).toContain(episode.url);
	expect(written[0].content).toContain('feedUrl: "podnotes-private-feed:Paid"');
	expect(written[0].content).toContain(
		"[Resume in PodNotes](obsidian://podnotes?episodeName=Private%20episode&url=podnotes-private-feed%3APaid&guid=episode-1)",
	);
	expect(written[0].content).not.toContain("NOTE_SENTINEL");
});

test("an unsubscribed private episode writes no feed address and keeps its live URL", async () => {
	const written = noteVault(false);
	await createPodcastNoteFileIfNotExists(plugin, episode);
	expect(written).toHaveLength(1);
	expect(written[0].content).toContain("# Private episode");
	expect(written[0].content).toContain(episode.url);
	expect(written[0].content).not.toContain("NOTE_SENTINEL");
	expect(written[0].content).not.toMatch(/^feedUrl:/m);
	expect(episode.feedUrl).toBe(address);
});

test("the default note omits an empty resume label and keeps public resume links", () => {
	noteVault(false);
	const publicEpisode = { ...episode, feedUrl: "https://public.example.com/rss" };
	expect(NoteTemplateEngine(DEFAULT_SETTINGS.note.template, publicEpisode)).toContain(
		`[Resume in PodNotes](${buildEpisodeResumeLink(publicEpisode)})`,
	);
	expect(NoteTemplateEngine(DEFAULT_SETTINGS.note.template, episode)).not.toContain(
		"Resume in PodNotes",
	);
});

test("a saved template keeps its resume line, and a resume label is plain text", () => {
	noteVault(false);
	const saved = "[Resume in PodNotes]({{episodelink}})";
	const publicEpisode = { ...episode, feedUrl: "https://public.example.com/rss" };
	const link =
		"obsidian://podnotes?episodeName=Private%20episode&url=https%3A%2F%2Fpublic.example.com%2Frss&guid=episode-1";
	expect(NoteTemplateEngine(saved, episode)).toBe("[Resume in PodNotes]()");
	expect(NoteTemplateEngine(saved, publicEpisode)).toBe(`[Resume in PodNotes](${link})`);
	expect(NoteTemplateEngine("{{episodelink:Resume [here]}}", publicEpisode)).toBe(
		`[Resume \\[here\\]](${link})`,
	);
});

test("an unsubscribed feed note names its safe placeholder and leaves a public feed alone", () => {
	noteVault(false);
	const feed = {
		title: "Paid",
		url: address,
		artworkUrl: "",
		description: `Your feed: ${address}.`,
	};
	const publicUrl = "https://public.example.com/rss";
	expect(
		FeedNoteTemplateEngine("{{description}}", {
			...feed,
			url: publicUrl,
			description: `Your feed: ${publicUrl}.`,
		}),
	).toBe(`Your feed: ${publicUrl}.`);
	expect(FeedNoteTemplateEngine("{{description}}", feed)).toBe(
		"Your feed: podnotes-private-feed:Paid.",
	);
	const doubleEscaped = `Your feed: ${address.replace(":", "&amp;#58;")}.`;
	expect(FeedNoteTemplateEngine("{{description}}", { ...feed, description: doubleEscaped })).toBe(
		"Your feed: podnotes-private-feed:Paid.",
	);
});

test.each([
	address,
	`${address}.`,
	address.replace(":", "&#58;"),
	address.replace(":", "&amp;#58;"),
	address.replace(":", "%253A"),
	encodeURIComponent(address),
])(
	"an unsubscribed feed placeholder never reflects its private address from its name: %s",
	(title) => {
		noteVault(false);
		const rendered = FeedNoteTemplateEngine("{{description}}", {
			title,
			url: address,
			artworkUrl: "",
			description: `Your feed: ${address}.`,
		});
		expect(rendered).toBe("Your feed: podnotes-private-feed:.");
	},
);

test.each(["Paid", "Q&A", "99% Invisible"])(
	"an unsubscribed feed placeholder takes the plain title %s as its name",
	(title) => {
		noteVault(false);
		const rendered = FeedNoteTemplateEngine("{{description}}", {
			title,
			url: address,
			artworkUrl: "",
			description: `Your feed: ${address}.`,
		});
		expect(rendered).toBe(`Your feed: podnotes-private-feed:${encodeURIComponent(title)}.`);
	},
);

test.each([
	address,
	"https://user:API_SENTINEL@private.example.com/rss",
	"https://priv3.supercast.com/feeds/API_SENTINEL/feed.xml",
	"https://subscribers.transistor.fm/API_SENTINEL",
])("the public resume-link builder refuses an unsubscribed private feed: %s", (feedUrl) => {
	noteVault(false);
	expect(buildEpisodeResumeLink({ ...episode, feedUrl })).toBe("");
});

test.each([
	["title", { title: `Feed ${address}` }, "PodNotes/Paid/Feed podnotes-private-feedPaid.md"],
	["GUID", { guid: `${address}#1` }, "PodNotes/Paid/Private episode.md"],
])(
	"an episode whose %s quotes a subscribed feed gets no link or identity",
	async (_, quoting, path) => {
		const written = noteVault(true);
		const quoted: Episode = { ...episode, feedUrl: placeholder, ...quoting };
		expect(formatEpisodeTimestamp(quoted, 65, "HH:mm:ss", true)).toBe("00:01:05");
		expect(formatEpisodeTimestamp(quoted, 65, "HH:mm:ss", true, 70)).toBe("00:01:05-00:01:10");
		expect(buildEpisodeResumeLink(quoted)).toBe("");
		await createPodcastNoteFileIfNotExists(plugin, quoted);
		expect(written).toHaveLength(1);
		expect(written[0].path).toBe(path);
		expect(written[0].content).not.toContain("Resume in PodNotes");
		expect(written[0].content).not.toMatch(/^(guid|feedUrl):/m);
		expect(written[0].content).not.toContain("NOTE_SENTINEL");
	},
);

test.each([`Your feed: ${address.replace("_", "&#95;")}`, `Your feed: &lt;${address}&gt;`])(
	"a description that spells a subscribed feed with entities is redacted: %s",
	async (html) => {
		const written = noteVault(true);
		const rss = `<rss><channel><title>Paid</title><item><title>Private episode</title><enclosure url="${episode.streamUrl}"/><description><![CDATA[<p>${html}</p>]]></description></item></channel></rss>`;
		const [item] = new FeedDocumentParser().parseEpisodes(rss).episodes;
		await createPodcastNoteFileIfNotExists(plugin, {
			...item,
			url: episode.url,
			podcastName: "Paid",
			feedUrl: placeholder,
		});
		expect(written).toHaveLength(1);
		expect(written[0].content).toContain("Your feed: ");
		expect(written[0].content).toContain("podnotes-private-feed:Paid");
		expect(written[0].content).not.toContain("NOTE_SENTINEL");
	},
);

test.each([
	[address, ""],
	[
		"https://cdn.example.com/art.jpg?token=ART_SIGNATURE",
		"https://cdn.example.com/art.jpg?token=ART_SIGNATURE",
	],
])("{{feedartwork}} for saved artwork %s renders %j", (artworkUrl, expected) => {
	noteVault(true, artworkUrl);
	expect(NoteTemplateEngine("{{feedartwork}}", { ...episode, feedUrl: placeholder })).toBe(
		expected,
	);
});

test("a template that quotes a subscribed feed renders its placeholder", () => {
	noteVault(true);
	expect(
		NoteTemplateEngine(`Feed: ${address}\n{{title}}`, { ...episode, feedUrl: placeholder }),
	).toBe("Feed: podnotes-private-feed:Paid\nPrivate episode");
});

test("chapters and transcripts that quote a subscribed feed render its placeholder", () => {
	noteVault(true);
	const quoted = `Your feed: ${address}.`;
	const chapters = [{ startTime: 0, title: quoted }];
	expect(NoteTemplateEngine("{{chapters}}", episode, { chapters })).toBe(
		"- 0:00 Your feed: podnotes\\-private\\-feed:Paid\\.",
	);
	expect(TranscriptTemplateEngine("{{transcript}}", episode, quoted)).toBe(
		"Your feed: podnotes-private-feed:Paid.",
	);
});

test("a feed note for an unsubscribed private feed writes no feed address", () => {
	noteVault(false);
	const feed = {
		title: "Paid",
		url: address,
		artworkUrl: "",
		description: `Your feed: ${address}.`,
	};
	expect(FeedNoteTemplateEngine("{{feedurl}}|{{description}}", feed)).toBe(
		"|Your feed: podnotes-private-feed:Paid.",
	);
	expect(FeedFilePathTemplateEngine("{{title}}", { ...feed, title: `Paid ${address}` })).toBe(
		"Paid podnotes-private-feed",
	);
});

test.each([
	["a style", "<style>x</style>"],
	["a script", "<script>x</script>"],
	["a title", "<title>x</title>"],
	["an iframe", "<iframe>x</iframe>"],
	["an image", '<img src="https://t.test/a.png">'],
])("a note redacts an address whose halves %s stood between", (_name, between) => {
	noteVault(true);
	const split = `<p><i>${address.slice(0, 20)}</i>${between}<i>${address.slice(20)}</i><br>Next</p>`;
	const note = NoteTemplateEngine("{{description}}", { ...episode, description: split });

	expect(note).toBe(`<p><i>${placeholder}</i><i></i><br>Next</p>`);
});

test("a note takes no script or style source from beside a redacted address", () => {
	noteVault(true);
	const description = `<div>${address.replace("NOTE", "<b>NOTE</b>")} <script>alert(1)</script><style>p { color: red }</style></div>`;

	expect(NoteTemplateEngine("{{description}}", { ...episode, description })).toBe(
		`<div>${placeholder}<b></b> </div>`,
	);
});
