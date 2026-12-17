import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import getUniversalPodcastLink from "./getUniversalPodcastLink";
import { queryiTunesPodcasts } from "./iTunesAPIConsumer";
import { get, writable } from "svelte/store";
import type { PodcastFeed } from "./types/PodcastFeed";
import type { IAPI } from "./API/IAPI";
import type { Episode } from "./types/Episode";
import { fetchJsonWithTimeout } from "./utility/networkRequest";

const savedFeeds = writable<Record<string, PodcastFeed>>({});
const noticeSpy = vi.fn();

vi.mock("obsidian", async (importOriginal) => {
	const actual = await importOriginal<typeof import("obsidian")>();
	return {
		...actual,
		// A spy class so we can assert which user-facing messages were shown.
		Notice: class {
			message?: string;
			constructor(message?: string) {
				this.message = message;
				noticeSpy(message);
			}
			hide(): void {}
		},
	};
});

vi.mock("./iTunesAPIConsumer", () => ({
	queryiTunesPodcasts: vi.fn(),
}));

vi.mock("./utility/networkRequest", () => ({
	fetchJsonWithTimeout: vi.fn(),
}));

const requestMock = vi.mocked(fetchJsonWithTimeout);
const queryiTunesMock = vi.mocked(queryiTunesPodcasts);

const podcast: Episode = {
	title: "Episode One",
	streamUrl: "https://feeds.example.com/ep1.mp3",
	url: "https://feeds.example.com/ep1",
	description: "",
	content: "",
	podcastName: "Example Show",
	feedUrl: "https://feeds.example.com/rss",
};

const api = { podcast } as unknown as IAPI;

function noticeMessages(): (string | undefined)[] {
	return noticeSpy.mock.calls.map((call) => call[0] as string | undefined);
}

let writeTextMock: ReturnType<typeof vi.fn>;

function setClipboard(impl?: () => Promise<void>) {
	writeTextMock = vi.fn(impl ?? (() => Promise.resolve()));
	Object.defineProperty(globalThis, "navigator", {
		value: { clipboard: { writeText: writeTextMock } },
		configurable: true,
		writable: true,
	});
}

function removeClipboard() {
	Object.defineProperty(globalThis, "navigator", {
		value: {},
		configurable: true,
		writable: true,
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.spyOn(console, "error").mockImplementation(() => {});
	savedFeeds.set({});
	requestMock.mockResolvedValue({
		episodes: [{ episodeId: "ep-123", title: "Episode One" }],
	});
	queryiTunesMock.mockResolvedValue([]);
	setClipboard();
});

afterEach(() => {
	vi.restoreAllMocks();
	savedFeeds.set({});
});

describe("getUniversalPodcastLink", () => {
	test("does nothing while no episode is selected", async () => {
		await expect(
			getUniversalPodcastLink({ podcast: undefined } as unknown as IAPI, get(savedFeeds)),
		).resolves.toBeUndefined();

		expect(queryiTunesMock).not.toHaveBeenCalled();
		expect(requestMock).not.toHaveBeenCalled();
		expect(writeTextMock).not.toHaveBeenCalled();
	});

	test("uses the saved feed's collectionId and skips the iTunes re-query", async () => {
		savedFeeds.set({
			"Example Show": {
				title: "Example Show",
				url: "https://feeds.example.com/rss",
				artworkUrl: "",
				collectionId: "555",
			},
		});

		await getUniversalPodcastLink(api, get(savedFeeds));

		expect(queryiTunesMock).not.toHaveBeenCalled();
		expect(requestMock).toHaveBeenCalledWith("https://pod.link/555.json?limit=1000", {
			timeoutMs: 15_000,
			maxResponseBytes: 4 * 1024 * 1024,
			acceptedStatuses: [200],
		});
		expect(writeTextMock).toHaveBeenCalledWith("https://pod.link/555/episode/ep-123");
		expect(noticeMessages()).toContain("Universal episode link copied to clipboard.");
	});

	test("matches a saved feed by normalized url when the key differs", async () => {
		savedFeeds.set({
			"Different Key": {
				title: "Different Key",
				// Trailing slash + different case must still match the episode feedUrl.
				url: "HTTPS://Feeds.Example.com/RSS/",
				artworkUrl: "",
				collectionId: "777",
			},
		});

		await getUniversalPodcastLink(api, get(savedFeeds));

		expect(queryiTunesMock).not.toHaveBeenCalled();
		expect(writeTextMock).toHaveBeenCalledWith("https://pod.link/777/episode/ep-123");
	});

	test("prefers a saved feed whose URL matches over the name-keyed entry (#213)", async () => {
		savedFeeds.set({
			// Name-keyed entry that points at a DIFFERENT feed.
			"Example Show": {
				title: "Example Show",
				url: "https://other.example.com/rss",
				artworkUrl: "",
				collectionId: "111",
			},
			// A different key whose URL matches the playing episode's feedUrl.
			Mirror: {
				title: "Mirror",
				url: "https://feeds.example.com/rss",
				artworkUrl: "",
				collectionId: "222",
			},
		});

		await getUniversalPodcastLink(api, get(savedFeeds));

		expect(queryiTunesMock).not.toHaveBeenCalled();
		expect(writeTextMock).toHaveBeenCalledWith("https://pod.link/222/episode/ep-123");
	});

	test("uses the playing podcast's own saved feed when two saved podcasts share its URL", async () => {
		savedFeeds.set({
			"Example Show": {
				title: "Example Show",
				url: "https://feeds.example.com/rss",
				artworkUrl: "",
				collectionId: "111",
			},
			"Example Show Alias": {
				title: "Example Show Alias",
				url: "https://feeds.example.com/rss",
				artworkUrl: "",
				collectionId: "222",
			},
		});

		await getUniversalPodcastLink(
			{
				podcast: { ...podcast, podcastName: "Example Show Alias" },
			} as unknown as IAPI,
			get(savedFeeds),
		);

		expect(requestMock).toHaveBeenCalledWith(
			"https://pod.link/222.json?limit=1000",
			expect.anything(),
		);
		expect(writeTextMock).toHaveBeenCalledWith("https://pod.link/222/episode/ep-123");
	});

	test("prefers the playing podcast's own key over an earlier entry with the same URL and title", async () => {
		savedFeeds.set({
			"Example Show": {
				title: "Example Show Alias",
				url: "https://feeds.example.com/rss",
				artworkUrl: "",
				collectionId: "111",
			},
			"Example Show Alias": {
				title: "Example Show Alias",
				url: "https://feeds.example.com/rss",
				artworkUrl: "",
				collectionId: "222",
			},
		});

		await getUniversalPodcastLink(
			{
				podcast: { ...podcast, podcastName: "Example Show Alias" },
			} as unknown as IAPI,
			get(savedFeeds),
		);

		expect(writeTextMock).toHaveBeenCalledWith("https://pod.link/222/episode/ep-123");
	});

	test("a podcast named like an object property still finds its saved feed by name", async () => {
		savedFeeds.set({
			Renamed: {
				title: "toString",
				url: "https://other.example.com/rss",
				artworkUrl: "",
				collectionId: "333",
			},
		});

		await getUniversalPodcastLink(
			{
				podcast: { ...podcast, podcastName: "toString" },
			} as unknown as IAPI,
			get(savedFeeds),
		);

		expect(queryiTunesMock).not.toHaveBeenCalled();
		expect(writeTextMock).toHaveBeenCalledWith("https://pod.link/333/episode/ep-123");
	});

	test("an episode without an iTunes title asks pod.link for its own title", async () => {
		savedFeeds.set({
			"Example Show": {
				title: "Example Show",
				url: "https://feeds.example.com/rss",
				artworkUrl: "",
				collectionId: "555",
			},
		});

		await getUniversalPodcastLink(
			{
				podcast: { ...podcast, itunesTitle: "" },
			} as unknown as IAPI,
			get(savedFeeds),
		);

		expect(writeTextMock).toHaveBeenCalledWith("https://pod.link/555/episode/ep-123");
	});

	test("falls back to a tolerant iTunes match when no saved collectionId exists", async () => {
		queryiTunesMock.mockResolvedValue([
			{
				feed: {
					title: "Unrelated title casing",
					url: "https://feeds.example.com/rss/",
					artworkUrl: "",
					collectionId: "999",
				},
			},
		]);

		await getUniversalPodcastLink(api, get(savedFeeds));

		expect(queryiTunesMock).toHaveBeenCalledWith("Example Show");
		expect(writeTextMock).toHaveBeenCalledWith("https://pod.link/999/episode/ep-123");
	});

	test("prefers the feed-URL match over an earlier same-title iTunes result (#213)", async () => {
		queryiTunesMock.mockResolvedValue([
			{
				// A duplicate/rehosted show with the SAME title but a different feed,
				// returned first by iTunes.
				feed: {
					title: "Example Show",
					url: "https://other.example.com/rss",
					artworkUrl: "",
					collectionId: "111",
				},
			},
			{
				// The real one, matched by normalized feed URL (trailing slash/case).
				feed: {
					title: "Example Show (mirror)",
					url: "https://feeds.example.com/rss/",
					artworkUrl: "",
					collectionId: "222",
				},
			},
		]);

		await getUniversalPodcastLink(api, get(savedFeeds));

		expect(writeTextMock).toHaveBeenCalledWith("https://pod.link/222/episode/ep-123");
	});

	test("shows an actionable notice when the podcast cannot be matched", async () => {
		queryiTunesMock.mockResolvedValue([]);

		await getUniversalPodcastLink(api, get(savedFeeds));

		expect(requestMock).not.toHaveBeenCalled();
		expect(writeTextMock).not.toHaveBeenCalled();
		expect(noticeMessages()).toContain(
			'Could not find "Example Show" on Apple Podcasts to build a universal link.',
		);
	});

	test("does not announce success when the clipboard write rejects", async () => {
		savedFeeds.set({
			"Example Show": {
				title: "Example Show",
				url: "https://feeds.example.com/rss",
				artworkUrl: "",
				collectionId: "555",
			},
		});
		setClipboard(() => Promise.reject(new Error("denied")));

		await getUniversalPodcastLink(api, get(savedFeeds));

		expect(noticeMessages()).not.toContain("Universal episode link copied to clipboard.");
		expect(noticeMessages()).toContain(
			"Could not copy to clipboard. Episode link: https://pod.link/555/episode/ep-123",
		);
	});

	test("surfaces the link when the clipboard API is unavailable", async () => {
		savedFeeds.set({
			"Example Show": {
				title: "Example Show",
				url: "https://feeds.example.com/rss",
				artworkUrl: "",
				collectionId: "555",
			},
		});
		removeClipboard();

		await getUniversalPodcastLink(api, get(savedFeeds));

		expect(noticeMessages()).toContain(
			"Clipboard unavailable. Episode link: https://pod.link/555/episode/ep-123",
		);
	});
});
