// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { SecretStorage, TFile } from "obsidian";
import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, type Mock, test, vi } from "vitest";
import type { ParsedFeedEpisodes, TranscriptLink } from "src/parser/feedDocumentParser";
import { FeedRepository } from "src/services/FeedRepository";
import { FeedUrlRepository } from "src/services/FeedUrlRepository";
import { renderTranscriptBody, timestampStyle } from "src/services/publishedTranscript";
import { DEFAULT_SETTINGS } from "src/constants";
import { TranscriptTemplateEngine } from "src/TemplateEngine";
import { privateFeedAddresses } from "src/services/privateFeeds";
import type { Episode } from "src/types/Episode";
import { NetworkError } from "src/utility/networkRequest";
import { privateFeedPlaceholder } from "src/utility/privateFeedUrl";
import type { FakeDocument } from "../../../tests/mocks/fakeMedia";
import { feedItem, MemoryStorage } from "../../../tests/mocks/feeds";
import type { Keymap as FakeKeymap } from "../../../tests/mocks/obsidian";
import { currentRowTop, layOut } from "../../../tests/mocks/panelLayout";
import {
	installResizeObserver,
	type FakeResizeObservers,
} from "../../../tests/mocks/resizeObserver";
import { createTestServices, NO_DEVICE, type TestServices } from "../../../tests/mocks/services";
import PodcastView from "./PodcastView.svelte";

const fetchTextMock = vi.hoisted(() => vi.fn());

vi.mock("src/utility/networkRequest", async (importOriginal) => ({
	...(await importOriginal<typeof import("src/utility/networkRequest")>()),
	fetchTextWithTimeout: fetchTextMock,
}));

const CUES: ReadonlyArray<readonly [string, string]> = [
	["Maya Lind", "Welcome back to Field Notes."],
	["Maya Lind", "Today we build a memory palace together."],
	["Ana Ilic", "Where does the palace start?"],
	["Ana Ilic", "At your own front door."],
	["Maya Lind", "Then every room holds one idea."],
	["Maya Lind", "The stranger the image, the longer it stays."],
	["Ana Ilic", "And spaced repetition does the rest."],
	["Ana Ilic", "Walk the Palace again a day later."],
	["Maya Lind", "Then a week later, then a month later."],
	["Maya Lind", "That is the whole method."],
];
const LINES = CUES.map(([, text]) => text);
const clock = (seconds: number) => `00:00:${String(seconds).padStart(2, "0")}.000`;
const VTT = `WEBVTT\n\n${CUES.map(
	([speaker, text], index) =>
		`${clock(index * 6)} --> ${clock(index * 6 + 6)}\n<v ${speaker}>${text}`,
).join("\n\n")}\n`;
const VTT_LINK: TranscriptLink = { url: "1.vtt", type: "text/vtt" };
const SECRET = "https://private.test/s3cret/feed.xml?auth=s3cret";

let services: TestServices;
let doc: FakeDocument;
let dispose: () => void;
let widths: FakeResizeObservers;
let feeds: FeedRepository;
let loadFeed: Mock<(url: string) => Promise<ParsedFeedEpisodes>>;
let episodes: Array<{ episode: Episode; transcripts: TranscriptLink[] }>;
let made = 0;

function episodeOf(transcripts: TranscriptLink[], overrides: Partial<Episode> = {}): Episode {
	made++;
	const episode: Episode = {
		title: `Episode ${made}`,
		streamUrl: `https://pod.test/${made}.mp3`,
		url: "",
		description: "",
		content: "",
		podcastName: "Field Notes",
		feedUrl: "https://pod.test/feed.xml",
		duration: 1800,
		...overrides,
	};
	episodes.push({ episode, transcripts });
	return episode;
}

beforeEach(() => {
	episodes = [];
	fetchTextMock.mockReset();
	fetchTextMock.mockResolvedValue(VTT);
	loadFeed = vi.fn(async () => ({
		feed: { title: "Field Notes" },
		episodes: episodes.map(({ episode, transcripts }) => ({
			...feedItem(episode),
			transcripts,
		})),
	}));
	feeds = new FeedRepository({
		load: loadFeed,
		resolveUrl: (feed) => feed.url,
		storage: new MemoryStorage(),
		now: Date.now,
	});
	({ services, doc, dispose } = createTestServices({ feeds }));
	services.library.savedFeeds.set({
		"Field Notes": { title: "Field Notes", url: "https://pod.test/feed.xml", artworkUrl: "" },
	});
	widths = installResizeObserver();
});

afterEach(() => {
	widths.uninstall();
	dispose();
	vi.restoreAllMocks();
});

async function openTranscript(played: Episode, time = 0, width = 320) {
	const result = render(PodcastView, { props: { services } });
	widths.resize(result.container.querySelector(".podcast-view")!, width);
	services.player.play(played);
	doc.media.duration = 1800;
	doc.media.emit("loadedmetadata");
	services.player.pause();
	doc.media.currentTime = time;
	doc.media.emit("timeupdate");
	services.navigation.expand();
	await tick();
	await fireEvent.click(switchButton("Transcript"));
	return result;
}

/** A vault of notes and their text, which tells its listeners when a note is edited. */
function vaultOf(notes: Map<string, { file: TFile; text: string }>) {
	type Listener = { name: string; callback(file: TFile): void };
	const listeners = new Set<Listener>();
	const vault = {
		getFileByPath: (path: string) => notes.get(path)?.file ?? null,
		cachedRead: vi.fn(async (file: TFile) => notes.get(file.path)?.text ?? ""),
		on: (name: string, callback: (file: TFile) => void): Listener => {
			const listener = { name, callback };
			listeners.add(listener);
			return listener;
		},
		offref: (listener: Listener) => listeners.delete(listener),
	};
	Object.assign(services.app, { vault });
	const openFile = vi.fn((_file: TFile) => {});
	Object.assign(services.app.workspace, { getLeaf: vi.fn(() => ({ openFile })) });
	const modify = (file: TFile) => {
		for (const { name, callback } of listeners) if (name === "modify") callback(file);
	};
	return { vault, listeners, openFile, modify };
}

/** A transcript note saved before for `played`, and the spy that opens a note. */
function noteSavedBefore(played: Episode, text = "") {
	const settings = get(services.library.settings);
	settings.transcript.path = "Transcripts/{{title}}.md";
	services.library.settingsChanged();
	const saved = Object.assign(new TFile(), { path: `Transcripts/${played.title}.md` });
	const notes = new Map([[saved.path, { file: saved, text }]]);
	return { saved, notes, ...vaultOf(notes) };
}

async function at(time: number) {
	doc.media.currentTime = time;
	doc.media.emit("timeupdate");
	await tick();
}

const switchButton = (name: string) =>
	within(screen.getByRole("group", { name: "Player panels" })).getByRole("button", { name });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const transcript = () => screen.findByRole("list", { name: "Transcript" });
const lineButton = (text: string) =>
	within(screen.getByRole("list", { name: "Transcript" })).getByRole("button", {
		name: new RegExp(`${text}$`),
	});
const rows = () =>
	within(screen.getByRole("list", { name: "Transcript" }))
		.getAllByRole("listitem")
		.map((row) => row.textContent?.replace(/\s+/g, " ").trim());
const currentLine = () =>
	within(screen.getByRole("list", { name: "Transcript" })).queryByRole("button", {
		current: true,
	})?.lastElementChild?.textContent;
const hitLine = () =>
	screen.getByRole("list", { name: "Transcript" }).querySelector(".is-hit")?.lastElementChild
		?.textContent;
const marks = () => [...document.querySelectorAll("mark")].map((mark) => mark.textContent);
const keymap = () => services.app.keymap as unknown as FakeKeymap;
const press = (key: string, target: Element = document.activeElement ?? document.body) => {
	const event = new KeyboardEvent("keydown", { key, bubbles: true });
	Object.defineProperty(event, "target", { value: target });
	keymap().dispatch(event);
};

describe("a published transcript", () => {
	test("lists its lines with their times and speakers, and marks the line playing now", async () => {
		await openTranscript(episodeOf([VTT_LINK]), 0);
		await transcript();

		expect(rows()).toEqual([
			"Maya Lind 0:00 Welcome back to Field Notes.",
			"0:06 Today we build a memory palace together.",
			"Ana Ilic 0:12 Where does the palace start?",
			"0:18 At your own front door.",
			"Maya Lind 0:24 Then every room holds one idea.",
			"0:30 The stranger the image, the longer it stays.",
			"Ana Ilic 0:36 And spaced repetition does the rest.",
			"0:42 Walk the Palace again a day later.",
			"Maya Lind 0:48 Then a week later, then a month later.",
			"0:54 That is the whole method.",
		]);
		expect(currentLine()).toBe(LINES[0]);
		await at(7);
		expect(currentLine()).toBe(LINES[1]);
		await at(43);
		expect(currentLine()).toBe(LINES[7]);

		await fireEvent.click(button("Find in transcript"));
		await fireEvent.input(screen.getByRole("searchbox", { name: "Find in transcript" }), {
			target: { value: "palace" },
		});
		expect(currentLine()).toBe(LINES[7]);
	});

	test("a tapped line plays from its start", async () => {
		await openTranscript(episodeOf([VTT_LINK]), 0);
		await transcript();
		expect(get(services.player.state).status).toBe("paused");

		await fireEvent.click(lineButton(LINES[6]));

		expect(get(services.player.state)).toMatchObject({ currentTime: 36, status: "playing" });
		expect(currentLine()).toBe(LINES[6]);
	});

	test("follows the line playing now until the user scrolls, then Follow brings it back", async () => {
		await openTranscript(episodeOf([VTT_LINK]), 0);
		const list = await transcript();
		layOut(list);

		await at(13);
		await tick();
		expect(list.scrollTop, "row 2, under row 1 and the faded edge").toBe(28);
		expect(screen.queryByRole("button", { name: "Follow" })).toBeNull();

		list.scrollTop = 10;
		await tick();
		await tick();
		const follow = button("Follow");
		expect(follow.closest("[aria-live=polite]")).not.toBeNull();
		await at(19);
		await tick();
		expect(list.scrollTop, "the reader stays where they scrolled").toBe(10);

		await fireEvent.click(follow);
		await tick();
		expect(list.scrollTop, "row 3, under row 2 and the faded edge").toBe(68);
		expect(screen.queryByRole("button", { name: "Follow" })).toBeNull();
		expect(get(services.player.state).status).toBe("paused");
	});

	// Each case lists the panel's height, the rows' heights by index where not 40 px, and where
	// row 5, the line at 0:31, starts. The faded edges are 12 px at the top and 20 px at the bottom.
	test.each([
		["under the whole lines that fit in the panel's top third", 248, { 3: 30, 4: 30 }, 72],
		[
			"under just the line before it, where a third of the way down would cut the line above that",
			270,
			{ 4: 60 },
			72,
		],
		["lower, under the whole of a line before it that is taller", 248, { 4: 140, 5: 63 }, 152],
		["higher, above the faded bottom edge, when it is long too", 248, { 4: 100, 5: 140 }, 88],
		["just under the faded top edge when it is taller than the panel", 248, { 5: 300 }, 12],
	])("follows a line %s", async (_name, height, tall, top) => {
		await openTranscript(episodeOf([VTT_LINK]), 0);
		const list = await transcript();
		layOut(list, { height, tall });

		await at(31);
		await tick();

		expect(currentLine()).toBe(LINES[5]);
		expect(currentRowTop(list)).toBe(top);
	});

	test("keeps following when a taller panel pulls the list back, and stops when the reader scrolls", async () => {
		await openTranscript(episodeOf([VTT_LINK]), 0);
		const list = await transcript();
		const resize = layOut(list);
		await at(43);
		await tick();
		expect(list.scrollTop, "row 7, under row 6 and the faded edge").toBe(228);

		resize(200);
		await tick();
		await tick();
		expect(list.scrollTop, "the last scroll position the rows leave").toBe(200);
		expect(screen.queryByRole("button", { name: "Follow" })).toBeNull();

		list.scrollTop = 150;
		await tick();
		await tick();
		expect(button("Follow")).toBeVisible();
	});

	test("Find shows the lines with a word, Enter and Shift+Enter step through them, and Escape closes Find before the player", async () => {
		await openTranscript(episodeOf([VTT_LINK]), 0);
		await transcript();
		await fireEvent.click(button("Find in transcript"));
		const field = screen.getByRole("searchbox", { name: "Find in transcript" });

		await fireEvent.input(field, { target: { value: "PALACE" } });
		expect(rows()).toEqual([
			"Maya Lind 0:06 Today we build a memory palace together.",
			"Ana Ilic 0:12 Where does the palace start?",
			"0:42 Walk the Palace again a day later.",
		]);
		expect(marks()).toEqual(["palace", "palace", "Palace"]);
		expect(hitLine()).toBe(LINES[1]);
		const step = async (shiftKey: boolean) => {
			await fireEvent.keyDown(field, { key: "Enter", shiftKey });
			return hitLine();
		};
		expect([await step(false), await step(false), await step(false)]).toEqual([
			LINES[2],
			LINES[7],
			LINES[1],
		]);
		expect([await step(true), await step(true)]).toEqual([LINES[7], LINES[2]]);

		await fireEvent.input(field, { target: { value: "zebra" } });
		expect(rows()).toEqual(["No lines match"]);

		press("Escape", field);
		await tick();
		expect(services.navigation.current.expanded, "the player stays open").toBe(true);
		expect(screen.queryByRole("searchbox")).toBeNull();
		expect(rows()).toHaveLength(10);
		expect(button("Find in transcript")).toHaveFocus();

		press("Escape");
		await tick();
		expect(services.navigation.current.expanded).toBe(false);
	});

	test("Find matches a dotted capital I as an i, and marks the letters it matched", async () => {
		fetchTextMock.mockResolvedValue(
			"WEBVTT\n\n00:00:00.000 --> 00:00:06.000\n\u0130stanbul calling, \u0130zmir next.\n",
		);
		await openTranscript(episodeOf([VTT_LINK]), 0);
		await transcript();
		await fireEvent.click(button("Find in transcript"));
		const field = screen.getByRole("searchbox", { name: "Find in transcript" });

		await fireEvent.input(field, { target: { value: "stanbul" } });
		expect(marks()).toEqual(["stanbul"]);
		await fireEvent.input(field, { target: { value: "IZMIR" } });
		expect(marks()).toEqual(["\u0130zmir"]);
	});

	test("another episode's transcript opens with Find closed and every line shown", async () => {
		const second = episodeOf([VTT_LINK]);
		await openTranscript(episodeOf([VTT_LINK]), 0);
		await transcript();
		await fireEvent.click(button("Find in transcript"));
		await fireEvent.input(screen.getByRole("searchbox", { name: "Find in transcript" }), {
			target: { value: "palace" },
		});
		expect(rows()).toHaveLength(3);

		services.player.play(second);
		await tick();

		await vi.waitFor(() => expect(rows()).toHaveLength(LINES.length));
		expect(screen.queryByRole("searchbox", { name: "Find in transcript" })).toBeNull();
		expect(marks()).toEqual([]);
	});

	test("Save as note hands the note to the transcribe command and writes nothing itself", async () => {
		const vault = {
			getFileByPath: () => null,
			create: vi.fn(),
			modify: vi.fn(),
			process: vi.fn(),
		};
		Object.assign(services.app, { vault });
		await openTranscript(episodeOf([VTT_LINK]), 0);
		await transcript();
		expect(
			button("Save as note"),
			"named by its label, with no aria-label that Obsidian would show as a tooltip",
		).not.toHaveAttribute("aria-label");

		await fireEvent.click(button("Save as note"));

		expect(services.saveTranscriptNote).toHaveBeenCalledExactlyOnceWith();
		expect([vault.create, vault.modify, vault.process].map((spy) => spy.mock.calls)).toEqual([
			[],
			[],
			[],
		]);
		expect(fetchTextMock).toHaveBeenCalledOnce();
		services.online.set(false);
		await tick();
		expect(button("Save as note")).toBeDisabled();
	});

	test("opens the note saved before, also offline, instead of saving it again, as long as it is there", async () => {
		const settings = get(services.library.settings);
		settings.transcript.path = "Transcripts/{{title}}.md";
		services.library.settingsChanged();
		const notes = new Map<string, { file: TFile; text: string }>();
		const note = (folder: string, { title }: Episode) =>
			Object.assign(new TFile(), { path: `${folder}/${title}.md` });
		const { openFile } = vaultOf(notes);
		const played = episodeOf([VTT_LINK]);
		const saved = note("Transcripts", played);
		notes.set(saved.path, { file: saved, text: "" });
		await openTranscript(played, 0);
		await transcript();
		services.online.set(false);
		await tick();

		expect(button("Open note")).toBeEnabled();
		await fireEvent.click(button("Open note"));
		expect(openFile).toHaveBeenCalledExactlyOnceWith(saved);
		expect(services.saveTranscriptNote).not.toHaveBeenCalled();

		notes.clear();
		services.rowHasNote.set(() => false);
		await tick();
		expect(button("Save as note"), "deleted, and offline").toBeDisabled();

		const moved = note("Elsewhere", played);
		notes.set(moved.path, { file: moved, text: "" });
		settings.transcript.path = "Elsewhere/{{title}}.md";
		services.library.settingsChanged();
		await tick();
		await fireEvent.click(button("Open note"));
		expect(openFile).toHaveBeenLastCalledWith(moved);
	});

	test("Save as note saves a video's feed transcript too, which needs no audio", async () => {
		await openTranscript(episodeOf([VTT_LINK], { mediaType: "video" }), 0);
		await transcript();

		await fireEvent.click(button("Save as note"));

		expect(services.saveTranscriptNote).toHaveBeenCalledExactlyOnceWith();
	});

	test("an untimed transcript reads as paragraphs, with no time to play from or follow", async () => {
		fetchTextMock.mockResolvedValue("First paragraph.\n\nSecond paragraph.");
		await openTranscript(episodeOf([{ url: "1.txt", type: "text/plain" }]), 30);
		const list = await transcript();

		list.scrollTop = 30;
		await fireEvent.scroll(list);

		expect(rows()).toEqual(["First paragraph.", "Second paragraph."]);
		expect(within(list).queryAllByRole("button")).toEqual([]);
		expect(list.querySelector("[aria-current]")).toBeNull();
		expect(screen.queryByRole("button", { name: "Follow" })).toBeNull();

		await fireEvent.click(button("Find in transcript"));
		const field = screen.getByRole("searchbox", { name: "Find in transcript" });
		await fireEvent.input(field, { target: { value: "paragraph" } });
		await fireEvent.keyDown(field, { key: "Enter" });
		expect(
			screen
				.getByRole("list", { name: "Transcript" })
				.querySelector(".is-hit")
				?.textContent?.trim(),
		).toBe("Second paragraph.");
	});

	test("shows once loaded: back from Up next it neither loads again nor fetches again", async () => {
		let answer!: (text: string) => void;
		fetchTextMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		await openTranscript(episodeOf([VTT_LINK]), 0);
		expect(await screen.findByText("Loading transcript")).toHaveAttribute("role", "status");
		answer(VTT);
		await transcript();

		await fireEvent.click(switchButton("Up next"));
		await fireEvent.click(switchButton("Transcript"));

		expect(screen.getByRole("list", { name: "Transcript" })).toBeInTheDocument();
		expect(screen.queryByText("Loading transcript")).toBeNull();
		expect(fetchTextMock).toHaveBeenCalledOnce();
	});
});

describe("a transcript that did not load", () => {
	test("offers Retry, which fetches it again", async () => {
		fetchTextMock.mockRejectedValueOnce(new NetworkError("unexpected-status", 500));
		await openTranscript(episodeOf([VTT_LINK]), 0);
		await screen.findByText("Transcript didn't load");
		expect(screen.getByRole("alert").querySelector("[data-icon]")).toHaveAttribute(
			"data-icon",
			"alert-triangle",
		);

		await fireEvent.click(button("Retry"));

		await transcript();
		expect(fetchTextMock).toHaveBeenCalledTimes(2);
	});

	test("never shows or logs a private feed's address from the failure", async () => {
		const logged = (["error", "warn", "info", "log", "debug"] as const).map((level) =>
			vi.spyOn(console, level),
		);
		vi.spyOn(feeds, "itemUrl").mockImplementation(() => {
			throw new Error(`Could not resolve 1.vtt against ${SECRET}`);
		});
		const { container } = await openTranscript(episodeOf([VTT_LINK]), 0);
		await screen.findByText("Transcript didn't load");

		expect(container.innerHTML).not.toContain("s3cret");
		expect(JSON.stringify(logged.map((spy) => spy.mock.calls))).not.toContain("s3cret");
	});

	test("never shows the private feed address a saved private feed's transcript quotes", async () => {
		const feedUrls = new FeedUrlRepository(new SecretStorage());
		const urlSecretId = feedUrls.store(SECRET);
		const placeholder = privateFeedPlaceholder("Field Notes");
		const savedFeeds = {
			"Field Notes": { title: "Field Notes", url: placeholder, urlSecretId, artworkUrl: "" },
		};
		Object.assign(services, {
			device: () => ({
				privateAddresses: privateFeedAddresses(savedFeeds, feedUrls),
				downloaded: () => undefined,
			}),
		});
		fetchTextMock.mockResolvedValue(
			`WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n<v Host>Your feed is ${SECRET}\n`,
		);
		const { container } = await openTranscript(
			episodeOf([VTT_LINK], { feedUrl: placeholder }),
			0,
		);
		await transcript();

		expect(rows()).toEqual([`Host 0:00 Your feed is ${placeholder}`]);
		expect(container.innerHTML).not.toContain("s3cret");
	});

	test("with a note saved before, offers Open note beside Retry, also offline", async () => {
		fetchTextMock.mockRejectedValueOnce(new NetworkError("unexpected-status", 500));
		const played = episodeOf([VTT_LINK]);
		const { saved, openFile } = noteSavedBefore(played);
		await openTranscript(played, 0);
		await screen.findByText("Transcript didn't load");
		services.online.set(false);
		await tick();

		await fireEvent.click(button("Open note"));

		expect(openFile).toHaveBeenCalledExactlyOnceWith(saved);
		expect(services.saveTranscriptNote).not.toHaveBeenCalled();
		expect(button("Retry")).toBeVisible();
	});

	test("when the feed itself did not load, offers Retry, not the paid transcription", async () => {
		const served = loadFeed.getMockImplementation()!;
		loadFeed.mockRejectedValue(new Error("offline"));
		await openTranscript(episodeOf([VTT_LINK]), 0);

		await screen.findByText("Transcript didn't load");
		expect(screen.queryByRole("button", { name: /^Transcribe with/ })).toBeNull();
		loadFeed.mockImplementation(served);
		await fireEvent.click(button("Retry"));
		await transcript();
	});
});

describe("an episode whose feed publishes no transcript", () => {
	test("offers the paid transcription, off while offline", async () => {
		await openTranscript(episodeOf([]), 0);
		const empty = (await screen.findByText("No transcript in this feed")).parentElement!;
		expect(empty).not.toHaveAttribute("role");
		expect(empty.querySelector("[data-icon]")).toHaveAttribute("data-icon", "captions");
		expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
		const paid = button("Transcribe with ElevenLabs Paid");

		await fireEvent.click(paid);
		expect(services.transcribeFromAudio).toHaveBeenCalledExactlyOnceWith();

		services.online.set(false);
		await tick();
		expect(paid).toBeDisabled();
	});

	test("with a transcript note saved before, offers Open note instead of the paid transcription", async () => {
		const played = episodeOf([]);
		const { saved, openFile } = noteSavedBefore(played);
		await openTranscript(played, 0);
		await screen.findByText("No transcript in this feed");
		expect(button("Open note"), "named by its label, with no tooltip").not.toHaveAttribute(
			"aria-label",
		);

		await fireEvent.click(button("Open note"));

		expect(openFile).toHaveBeenCalledExactlyOnceWith(saved);
		expect(screen.queryByRole("button", { name: /^Transcribe with/ })).toBeNull();
		expect(services.transcribeFromAudio).not.toHaveBeenCalled();
		expect(services.saveTranscriptNote).not.toHaveBeenCalled();
	});

	test("names the provider the settings choose", async () => {
		get(services.library.settings).transcript.provider = "deepgram";
		services.library.settingsChanged();
		await openTranscript(episodeOf([]), 0);

		expect(
			await screen.findByRole("button", { name: /^Transcribe with/ }),
		).toHaveAccessibleName("Transcribe with Deepgram Paid");
	});

	test("names the user's own server without calling it paid, and keeps it on while offline", async () => {
		get(services.library.settings).transcript.provider = "openai-compatible";
		services.library.settingsChanged();
		await openTranscript(episodeOf([]), 0);
		const own = await screen.findByRole("button", { name: /^Transcribe with/ });
		expect(own).toHaveAccessibleName("Transcribe with your server");

		// A server on this machine transcribes with no internet.
		services.online.set(false);
		await tick();
		expect(own).toBeEnabled();
	});

	test("offers no paid transcription for a video", async () => {
		await openTranscript(episodeOf([], { mediaType: "video" }), 0);

		await screen.findByText("No transcript in this feed");
		expect(screen.queryByRole("button", { name: /^Transcribe with/ })).toBeNull();
	});
});

describe("a saved transcript note", () => {
	const line = (seconds: number, speaker: string, text: string) =>
		`[00:00:${String(seconds).padStart(2, "0")}](obsidian://podnotes?episodeName=E&time=${seconds}.5) **${speaker}:** ${text}`;
	const NOTE = [
		"# Episode\n\nPodcast: Field Notes\nDate: 2026-11-30",
		line(0, "Maya Lind", "Welcome back to Field Notes\\."),
		line(30, "Ana Ilic", "Where does the palace start\\?"),
		line(45, "Ana Ilic", "At your own \\#front door."),
	].join("\n\n");
	const heading = () =>
		screen.getByRole("list", { name: "Transcript" }).closest<HTMLElement>(".pn-tx")!;

	test("shows its lines when the feed publishes none, and a tapped line plays from its time", async () => {
		const played = episodeOf([]);
		const { openFile, saved } = noteSavedBefore(played, NOTE);
		await openTranscript(played, 31);
		await transcript();

		expect(rows()).toEqual([
			"Maya Lind 0:00 Welcome back to Field Notes.",
			"Ana Ilic 0:30 Where does the palace start?",
			"0:45 At your own #front door.",
		]);
		expect(currentLine()).toBe("Where does the palace start?");
		expect(within(heading()).getByText("Saved note")).toBeVisible();
		expect(within(heading()).queryByText("Feed transcript")).toBeNull();
		expect(within(heading()).queryByText("Free")).toBeNull();

		await fireEvent.click(lineButton("At your own #front door."));
		expect(get(services.player.state)).toMatchObject({ currentTime: 45.5, status: "playing" });

		await fireEvent.click(button("Open note"));
		expect(openFile).toHaveBeenCalledExactlyOnceWith(saved);
	});

	test("shows an edit to the note, keeping its lines on screen while it reads the note again", async () => {
		const played = episodeOf([]);
		const { saved, notes, modify, vault } = noteSavedBefore(played, NOTE);
		await openTranscript(played, 0);
		await transcript();
		const other = Object.assign(new TFile(), { path: "Other.md" });

		modify(other);
		await tick();
		expect(vault.cachedRead).toHaveBeenCalledOnce();

		notes.set(saved.path, {
			file: saved,
			text: NOTE.replace("Field Notes\\.", "Field Notes, edited."),
		});
		modify(saved);
		await tick();
		expect(screen.queryByText("Loading transcript")).toBeNull();
		await vi.waitFor(() =>
			expect(rows()[0]).toBe("Maya Lind 0:00 Welcome back to Field Notes, edited."),
		);
	});

	test("shows a note saved while the panel is open, such as a finished transcription", async () => {
		const played = episodeOf([]);
		const { saved, notes } = noteSavedBefore(played, NOTE);
		notes.clear();
		await openTranscript(played, 0);
		await screen.findByText("No transcript in this feed");

		notes.set(saved.path, { file: saved, text: NOTE });
		services.rowHasNote.set(() => true);

		await transcript();
		expect(rows()).toHaveLength(3);
	});

	test("stops listening for edits once the note is gone or the panel closes", async () => {
		const played = episodeOf([]);
		const { notes, listeners } = noteSavedBefore(played, NOTE);
		const { unmount } = await openTranscript(played, 0);
		await transcript();
		expect(listeners.size).toBe(1);

		notes.clear();
		services.rowHasNote.set(() => false);
		await screen.findByText("No transcript in this feed");
		expect(listeners.size).toBe(0);

		unmount();
		expect(listeners.size).toBe(0);
	});

	test("shows an edit without asking the feed again when the note stands in for a failed feed", async () => {
		fetchTextMock.mockRejectedValue(new NetworkError("unexpected-status", 500));
		const played = episodeOf([VTT_LINK]);
		const { saved, notes, modify } = noteSavedBefore(played, NOTE);
		await openTranscript(played, 0);
		await transcript();
		const fetches = fetchTextMock.mock.calls.length;
		const loads = loadFeed.mock.calls.length;

		notes.set(saved.path, { file: saved, text: NOTE.replace("Field Notes\\.", "edited.") });
		modify(saved);

		await vi.waitFor(() => expect(rows()[0]).toBe("Maya Lind 0:00 Welcome back to edited."));
		expect(fetchTextMock).toHaveBeenCalledTimes(fetches);
		expect(loadFeed).toHaveBeenCalledTimes(loads);
	});

	test("stands in for a feed transcript that did not load, also offline", async () => {
		fetchTextMock.mockRejectedValue(new NetworkError("unexpected-status", 500));
		const played = episodeOf([VTT_LINK]);
		noteSavedBefore(played, NOTE);
		await openTranscript(played, 0);
		services.online.set(false);

		await transcript();
		expect(rows()).toHaveLength(3);
		expect(within(heading()).getByText("Saved note")).toBeVisible();
	});

	test("gives way to the transcript the feed publishes, also once the note is edited", async () => {
		const played = episodeOf([VTT_LINK]);
		const { vault, saved, modify } = noteSavedBefore(played, NOTE);
		await openTranscript(played, 0);
		await transcript();

		modify(saved);
		await tick();

		expect(rows()).toHaveLength(LINES.length);
		expect(within(heading()).getByText("Feed transcript")).toBeVisible();
		expect(vault.cachedRead).not.toHaveBeenCalled();
	});

	test("a note edited down to no text shows no transcript", async () => {
		const played = episodeOf([]);
		const { saved, notes, modify } = noteSavedBefore(played, NOTE);
		await openTranscript(played, 0);
		await transcript();

		notes.set(saved.path, { file: saved, text: "# Episode\n" });
		modify(saved);

		await screen.findByText("No transcript in this feed");
		expect(button("Open note")).toBeVisible();
	});

	test("a note saved with Short or Per segment renders finer Follow and click-to-jump rows without duplicate speaker headers", async () => {
		const played = episodeOf([]);
		const timeline = [
			{ start: 0, end: 4, speaker: "Maya Lind", text: "First idea." },
			{ start: 4, end: 8.5, speaker: "Maya Lind", text: "Second idea." },
			{ start: 8.5, end: 13, speaker: "Maya Lind", text: "Third idea." },
			{ start: 13, end: 17, speaker: "Ana Ilic", text: "Fourth idea." },
		] as const;
		const noteFor = (paragraphLength: "short" | "per-segment") =>
			TranscriptTemplateEngine(
				DEFAULT_SETTINGS.transcript.template,
				played,
				renderTranscriptBody(
					{ kind: "timed", cues: timeline },
					{
						episode: played,
						device: NO_DEVICE,
						speakerTemplate: DEFAULT_SETTINGS.transcript.diarization.speakerTemplate,
						timestamp: timestampStyle(DEFAULT_SETTINGS.timestamp.template),
						paragraphLength,
					},
				),
				NO_DEVICE,
			).text;

		const { saved, notes, modify } = noteSavedBefore(played, noteFor("short"));
		await openTranscript(played, 9);
		await transcript();

		expect(rows()).toEqual([
			"Maya Lind 0:00 First idea. Second idea.",
			"0:08 Third idea.",
			"Ana Ilic 0:13 Fourth idea.",
		]);
		expect(currentLine()).toBe("Third idea.");

		await fireEvent.click(lineButton("Fourth idea."));
		expect(doc.media.currentTime).toBe(13);

		notes.set(saved.path, { file: saved, text: noteFor("per-segment") });
		modify(saved);
		await vi.waitFor(() => expect(rows()).toHaveLength(4));
		expect(rows()).toEqual([
			"Maya Lind 0:00 First idea.",
			"0:04 Second idea.",
			"0:08 Third idea.",
			"Ana Ilic 0:13 Fourth idea.",
		]);
		await at(5);
		expect(currentLine()).toBe("Second idea.");
		await fireEvent.click(lineButton("Third idea."));
		expect(doc.media.currentTime).toBe(8.5);
	});
});
