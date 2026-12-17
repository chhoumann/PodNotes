import { TFile } from "obsidian";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ParsedEpisodeDocument, TranscriptLink } from "src/parser/feedDocumentParser";
import { FeedRepository } from "src/services/FeedRepository";
import type { Episode } from "src/types/Episode";
import { NetworkError } from "src/utility/networkRequest";
import { MemoryStorage, stubLegacyStorage } from "../../../tests/mocks/feeds";
import { NO_DEVICE } from "../../../tests/mocks/services";
import { transcriptFixture } from "../../../tests/mocks/transcriptFixtures";
import { cachedTranscript, lineAt, loadTranscript } from "./transcript";

const fetchTextMock = vi.hoisted(() => vi.fn());

vi.mock("src/utility/networkRequest", async (importOriginal) => ({
	...(await importOriginal<typeof import("src/utility/networkRequest")>()),
	fetchTextWithTimeout: fetchTextMock,
}));

const signal = new AbortController().signal;

function episode(number: number, transcripts: TranscriptLink[] = []) {
	const item: ParsedEpisodeDocument = {
		title: `Episode ${number}`,
		streamUrl: `https://media.test/${number}.mp3`,
		description: "",
		content: "",
		episodeDate: new Date(Date.UTC(2026, 0, number)),
		mediaType: "audio",
		transcripts,
	};
	const played: Episode = {
		title: item.title,
		streamUrl: item.streamUrl,
		url: "",
		description: "",
		content: "",
		podcastName: "Show",
		feedUrl: "https://show.test/feed.xml",
	};
	return { item, played };
}

function repository(items: ParsedEpisodeDocument[], url = "https://show.test/feed.xml") {
	const load = vi.fn(async () => ({ feed: { title: "Show" }, episodes: items }));
	const clock = { now: Date.UTC(2026, 9, 12) };
	const feeds = new FeedRepository({
		load,
		resolveUrl: (feed) => feed.url,
		storage: new MemoryStorage(),
		now: () => clock.now,
	});
	feeds.setSubscriptions({ Show: { title: "Show", url, artworkUrl: "" } });
	return { feeds, load, clock };
}

const SEVEN_HOURS = 7 * 3_600_000;

const vtt = (...cues: string[]) =>
	`WEBVTT\n\n${cues.map((cue, index) => `00:00:0${index}.000 --> 00:00:0${index + 1}.000\n${cue}`).join("\n\n")}\n`;

beforeEach(() => {
	stubLegacyStorage();
	fetchTextMock.mockReset();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("lineAt", () => {
	test("is the last line to start at or before the time, and -1 before the first", () => {
		const lines = [{ start: 2 }, { start: 6 }, { start: 12 }];

		expect([1, 2, 11.9, 12, 500].map((time) => lineAt(lines, time))).toEqual([-1, 0, 1, 2, 2]);
	});
});

describe("loadTranscript", () => {
	test("merges a word-level transcript into sentence lines a tap can land in", async () => {
		const { item, played } = episode(1, [{ url: "1.json", type: "application/json" }]);
		const { feeds } = repository([item]);
		fetchTextMock.mockResolvedValue(transcriptFixture("buzzcast.json"));

		const shown = await loadTranscript(feeds, played, signal, NO_DEVICE);
		const transcript = shown?.transcript;

		expect(shown?.source).toBe("feed");
		expect(transcript?.kind).toBe("timed");
		expect(transcript?.lines.slice(0, 3)).toEqual([
			{
				start: 0.16,
				end: 15.04,
				speaker: "Alban",
				text: "Moments ago, I just hit a professional milestone, a new accomplishment. All right, I'm gonna be using air quotes for this, but the first code that I ever wrote, and I'm now using air quotes for I wrote is now live in Buzzsprout as of like four minutes ago.",
			},
			{
				start: 15.2,
				end: 17.28,
				speaker: "Kevin",
				text: "Oh, your PR got accepted and merged?",
			},
			{ start: 17.44, end: 18.32, speaker: "Alban", text: "It's merged." },
		]);
		expect(fetchTextMock).toHaveBeenCalledWith("https://show.test/1.json", expect.anything());
	});

	test("an untimed transcript is its paragraphs", async () => {
		const { item, played } = episode(2, [{ url: "2.txt", type: "text/plain" }]);
		const { feeds } = repository([item]);
		fetchTextMock.mockResolvedValue("First paragraph.\n\nSecond paragraph.");

		await expect(loadTranscript(feeds, played, signal, NO_DEVICE)).resolves.toEqual({
			source: "feed",
			transcript: {
				kind: "untimed",
				lines: [{ text: "First paragraph." }, { text: "Second paragraph." }],
			},
		});
	});

	test("a feed without a transcript is none, and stays known as none", async () => {
		const { item, played } = episode(3);
		const { feeds, load } = repository([item]);

		expect(cachedTranscript(played)).toBeUndefined();
		await expect(loadTranscript(feeds, played, signal, NO_DEVICE)).resolves.toBeNull();

		expect(cachedTranscript(played)).toBeNull();
		expect(load).toHaveBeenCalledOnce();
		expect(fetchTextMock).not.toHaveBeenCalled();
	});

	test("keeps one episode: loading another replaces it", async () => {
		const first = episode(4, [{ url: "4.vtt", type: "text/vtt" }]);
		const second = episode(5);
		const { feeds } = repository([first.item, second.item]);
		fetchTextMock.mockResolvedValue(vtt("Only line."));

		const loaded = await loadTranscript(feeds, first.played, signal, NO_DEVICE);
		expect(cachedTranscript(first.played)).toBe(loaded?.transcript);
		await loadTranscript(feeds, second.played, signal, NO_DEVICE);

		expect(cachedTranscript(first.played)).toBeUndefined();
		expect(cachedTranscript(second.played)).toBeNull();
	});

	test("a transcript that failed to load is not kept, so the next load fetches it again", async () => {
		const { item, played } = episode(6, [{ url: "6.vtt", type: "text/vtt" }]);
		const { feeds } = repository([item]);
		fetchTextMock.mockRejectedValueOnce(new NetworkError("unexpected-status", 500));
		fetchTextMock.mockResolvedValueOnce(vtt("Back again."));

		await expect(loadTranscript(feeds, played, signal, NO_DEVICE)).rejects.toThrow(
			"The published transcript could not be fetched",
		);
		expect(cachedTranscript(played)).toBeUndefined();

		await expect(loadTranscript(feeds, played, signal, NO_DEVICE)).resolves.toEqual({
			source: "feed",
			transcript: {
				kind: "timed",
				lines: [{ start: 0, end: 1, speaker: undefined, text: "Back again." }],
			},
		});
		expect(fetchTextMock).toHaveBeenCalledTimes(2);
	});

	test("an episode a cached feed lacks, when the feed fails to refresh, fails rather than reporting no transcript", async () => {
		const { item, played } = episode(8, [{ url: "8.vtt", type: "text/vtt" }]);
		const { feeds, load, clock } = repository([episode(9).item]);
		await feeds.load(["Show"], "cached");
		clock.now += SEVEN_HOURS;
		load.mockRejectedValueOnce(new Error("offline"));

		await expect(loadTranscript(feeds, played, signal, NO_DEVICE)).rejects.toThrow();
		expect(cachedTranscript(played)).toBeUndefined();

		load.mockResolvedValueOnce({ feed: { title: "Show" }, episodes: [item] });
		fetchTextMock.mockResolvedValue(vtt("Found once the feed loads."));
		await expect(loadTranscript(feeds, played, signal, NO_DEVICE)).resolves.toMatchObject({
			transcript: { kind: "timed" },
		});
	});

	test("an episode a cached feed lists without a transcript has none, though the feed failed to refresh", async () => {
		const { item, played } = episode(10);
		const { feeds, load, clock } = repository([item]);
		await feeds.load(["Show"], "cached");
		clock.now += SEVEN_HOURS;
		load.mockRejectedValueOnce(new Error("offline"));

		await expect(loadTranscript(feeds, played, signal, NO_DEVICE)).resolves.toBeNull();
	});

	test.each([
		[
			"timed",
			{ url: "11.vtt", type: "text/vtt" },
			(feed: string) => vtt(`<v Host ${feed}>Your feed: ${feed}`),
		],
		["untimed", { url: "11.txt", type: "text/plain" }, (feed: string) => `Your feed: ${feed}`],
	])(
		"%s transcript text quoting the episode's private feed shows no address",
		async (_, link, body) => {
			const secret = "https://private.test/rss?auth=REVIEW%2FSENTINEL";
			const { item, played } = episode(11, [link]);
			const { feeds } = repository([item], secret);
			fetchTextMock.mockResolvedValue(body(secret));

			const shown = await loadTranscript(
				feeds,
				{ ...played, feedUrl: secret },
				signal,
				NO_DEVICE,
			);

			expect(JSON.stringify(shown)).toContain("Your feed: podnotes-private-feed:Show");
			expect(JSON.stringify(shown)).not.toContain("SENTINEL");
		},
	);

	test("transcript text quoting the transcript's own credential-bearing address shows no credential", async () => {
		const captions = "https://show.test/12.vtt?token=TX_SENTINEL";
		const { item, played } = episode(12, [
			{ url: "12.vtt?token=TX_SENTINEL", type: "text/vtt" },
		]);
		const { feeds } = repository([item]);
		fetchTextMock.mockResolvedValue(vtt(`<v Host ${captions}>Read along at ${captions}`));

		const shown = await loadTranscript(feeds, played, signal, NO_DEVICE);

		expect(fetchTextMock).toHaveBeenCalledWith(captions, expect.anything());
		expect(shown?.transcript).toEqual({
			kind: "timed",
			lines: [
				{
					start: 0,
					end: 1,
					speaker: "Host podnotes-private-feed:Show",
					text: "Read along at podnotes-private-feed:Show",
				},
			],
		});
	});

	test("a feed that did not load fails rather than reporting no transcript", async () => {
		const { item, played } = episode(7, [{ url: "7.vtt", type: "text/vtt" }]);
		const { feeds, load } = repository([item]);
		load.mockRejectedValueOnce(new Error("offline"));

		await expect(loadTranscript(feeds, played, signal, NO_DEVICE)).rejects.toThrow();
		expect(cachedTranscript(played)).toBeUndefined();

		fetchTextMock.mockResolvedValue(vtt("Found once the feed loads."));
		await expect(loadTranscript(feeds, played, signal, NO_DEVICE)).resolves.toMatchObject({
			transcript: { kind: "timed" },
		});
	});
});

describe("loadTranscript with a saved transcript note", () => {
	const NOTE = "# Episode\n\n[00:00:03](obsidian://podnotes?time=3.5) **Host:** From the note.";
	const saved = (text = NOTE) => {
		const cachedRead = vi.fn(async (_file: TFile) => text);
		const file = Object.assign(new TFile(), { path: "Transcripts/Episode.md" });
		return { cachedRead, note: { vault: { cachedRead }, file, speakerTemplate: "" } };
	};
	const fromNote = {
		source: "note",
		transcript: {
			kind: "timed",
			lines: [{ start: 3.5, speaker: "Host", text: "From the note." }],
		},
	};

	test("shows the feed's transcript first, without reading the note", async () => {
		const { item, played } = episode(20, [{ url: "20.vtt", type: "text/vtt" }]);
		const { feeds } = repository([item]);
		fetchTextMock.mockResolvedValue(vtt("From the feed."));
		const { cachedRead, note } = saved();

		const shown = await loadTranscript(feeds, played, signal, NO_DEVICE, note);

		expect(shown).toMatchObject({ source: "feed", transcript: { kind: "timed" } });
		expect(cachedRead).not.toHaveBeenCalled();
	});

	test("reads the note when the feed publishes none, and reads it again each time", async () => {
		const { item, played } = episode(21);
		const { feeds } = repository([item]);
		const { cachedRead, note } = saved();

		await expect(loadTranscript(feeds, played, signal, NO_DEVICE, note)).resolves.toEqual(
			fromNote,
		);
		cachedRead.mockResolvedValue(NOTE.replace("From the note.", "Edited."));
		const edited = await loadTranscript(feeds, played, signal, NO_DEVICE, note);

		expect(edited?.transcript.lines).toEqual([
			{ start: 3.5, speaker: "Host", text: "Edited." },
		]);
		expect(cachedRead).toHaveBeenCalledTimes(2);
		expect(cachedTranscript(played), "the feed's none stays cached").toBeNull();
	});

	test("reads the note when the feed's transcript did not load", async () => {
		const { item, played } = episode(22, [{ url: "22.vtt", type: "text/vtt" }]);
		const { feeds } = repository([item]);
		fetchTextMock.mockRejectedValue(new NetworkError("unexpected-status", 500));

		await expect(
			loadTranscript(feeds, played, signal, NO_DEVICE, saved().note),
		).resolves.toEqual(fromNote);
		await expect(
			loadTranscript(feeds, played, signal, NO_DEVICE, saved("# Empty").note),
		).rejects.toThrow("The published transcript could not be fetched");
	});

	test("an untimed note is its paragraphs, and an empty note is no transcript", async () => {
		const { item, played } = episode(23);
		const { feeds } = repository([item]);

		await expect(
			loadTranscript(feeds, played, signal, NO_DEVICE, saved("One.\n\nTwo.").note),
		).resolves.toEqual({
			source: "note",
			transcript: { kind: "untimed", lines: [{ text: "One." }, { text: "Two." }] },
		});
		await expect(
			loadTranscript(feeds, played, signal, NO_DEVICE, saved("").note),
		).resolves.toBeNull();
	});
});
