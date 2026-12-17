// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import * as obsidian from "obsidian";
import { TFile } from "obsidian";
import { get } from "svelte/store";
import getContextMenuHandler from "./getContextMenuHandler";
import { VIEW_TYPE } from "./constants";
import PodNotes from "./main";
import { PlayerController } from "./player/PlayerController";
import type { LibraryStore } from "./store";
import { createTestLibrary } from "../tests/mocks/services";
import { Navigation } from "./ui/PodcastView/Navigation";
import { FakeDocument } from "../tests/mocks/fakeMedia";

// `tsc` resolves `obsidian` to the real typings while Vitest aliases it to
// tests/mocks/obsidian.ts. Build a TFile (so `file instanceof TFile` holds in
// the handler) carrying the fields the handler reads off an audio file.
function audioFile(path: string): TFile {
	const file = new TFile();
	Object.assign(file as unknown as Record<string, unknown>, {
		path,
		extension: path.split(".").pop(),
		basename: path
			.split("/")
			.pop()
			?.replace(/\.[^.]+$/, ""),
		stat: { ctime: 0, mtime: 0, size: 1024 },
	});
	return file;
}

type CapturedItem = {
	title: string;
	icon: string;
	onClick: (() => Promise<void> | void) | null;
};

// Minimal Menu stand-in: records the item the handler adds and exposes its
// click callback so the test can invoke "Play with PodNotes".
function fakeMenu() {
	const items: CapturedItem[] = [];
	const menu = {
		items,
		addItem(cb: (item: unknown) => void) {
			const captured: CapturedItem = { title: "", icon: "", onClick: null };
			const item = {
				setIcon(icon: string) {
					captured.icon = icon;
					return item;
				},
				setTitle(title: string) {
					captured.title = title;
					return item;
				},
				setSection() {
					return item;
				},
				onClick(fn: () => Promise<void> | void) {
					captured.onClick = fn;
					return item;
				},
			};
			cb(item);
			items.push(captured);
			return menu;
		},
	};
	return menu;
}

function setupWorkspace(openLeaves: unknown[]) {
	const newLeaf = { setViewState: vi.fn().mockResolvedValue(undefined) };
	const workspace = {
		_fileMenuHandler: null as ((menu: unknown, file: unknown, source: string) => void) | null,
		on(event: string, cb: (menu: unknown, file: unknown, source: string) => void) {
			if (event === "file-menu") workspace._fileMenuHandler = cb;
			return { event } as unknown;
		},
		getLeavesOfType: vi.fn(() => openLeaves),
		getRightLeaf: vi.fn(() => newLeaf),
		revealLeaf: vi.fn(),
	};
	return { workspace, newLeaf };
}

let doc: FakeDocument;
let player: PlayerController;
let podnotes: PodNotes;
let downloadedEpisodes: LibraryStore["downloadedEpisodes"];
let playedEpisodes: LibraryStore["playedEpisodes"];
const playing = () => get(player.state).episode;

function makeApp(workspace: unknown, ...files: TFile[]) {
	const vault = {
		getFileByPath: (path: string) => files.find((file) => file.path === path) ?? null,
		getResourcePath: vi.fn((f: TFile) => `app://resource/${f.path}?1`),
	};
	(globalThis as { app?: unknown }).app = { vault };
	const { library, host: libraryHost } = createTestLibrary();
	({ downloadedEpisodes, playedEpisodes } = library);
	const host = {
		settings: libraryHost.settings,
		app: { vault },
		library,
		checkpoint: (update: () => void) => update(),
		saveSettings: vi.fn(() => Promise.resolve()),
	};
	doc = new FakeDocument();
	player = new PlayerController(doc.asPlayerDocument(), host as never);
	const app = {
		workspace,
		vault,
		fileManager: {
			generateMarkdownLink: vi.fn((target: TFile) => `[[${target.path}]]`),
		},
	};
	podnotes = Object.create(PodNotes.prototype) as PodNotes;
	Object.assign(podnotes, {
		...host,
		app,
		player,
		navigation: new Navigation(),
	});
	return app;
}

async function playFile(
	app: unknown,
	workspace: { _fileMenuHandler: unknown },
	file: TFile,
	title = "Play with PodNotes",
) {
	getContextMenuHandler(podnotes);
	const menu = fakeMenu();
	(workspace._fileMenuHandler as (menu: unknown, file: unknown, source: string) => void)(
		menu,
		file,
		"file-explorer-context-menu",
	);
	const play = menu.items.find((i) => i.title === title);
	expect(play).toBeTruthy();
	await play?.onClick?.();
	return menu;
}

afterEach(() => {
	(globalThis as { app?: unknown }).app = undefined;
	vi.restoreAllMocks();
});

describe("getContextMenuHandler — Play with PodNotes", () => {
	it("offers the item for audio files and plays the file", async () => {
		const file = audioFile("Audio/tone.mp3");
		const { workspace } = setupWorkspace([{}]);
		const app = makeApp(workspace, file);

		const menu = await playFile(app, workspace, file);

		const play = menu.items.find((i) => i.title === "Play with PodNotes");
		expect(play?.icon).toBe("play");
		expect(playing()).toMatchObject({
			title: "tone",
			podcastName: "local file",
			filePath: "Audio/tone.mp3",
			streamUrl: "app://resource/Audio/tone.mp3?1",
		});
		expect(doc.media.src).toBe("app://resource/Audio/tone.mp3?1");
		expect(doc.media.paused).toBe(false);
		expect(podnotes.navigation.current.expanded).toBe(true);
	});

	it("offers the item for local video files and preserves their media type", async () => {
		const file = audioFile("Videos/lecture.mp4");
		const { workspace } = setupWorkspace([{}]);
		const app = makeApp(workspace, file);

		const menu = await playFile(app, workspace, file, "Play as video with PodNotes");

		expect(menu.items.map((item) => item.title)).toEqual([
			"Play as audio with PodNotes",
			"Play as video with PodNotes",
		]);
		expect(playing()).toMatchObject({
			title: "lecture",
			podcastName: "local file",
			filePath: "Videos/lecture.mp4",
			mediaType: "video",
			streamUrl: "app://resource/Videos/lecture.mp4?1",
		});
		expect(doc.media.tagName).toBe("VIDEO");
		expect(podnotes.navigation.current.expanded).toBe(true);
	});

	it("can preserve local audio-only ambiguous container files as audio", async () => {
		const file = audioFile("Audio/lecture.mp4");
		const { workspace } = setupWorkspace([{}]);
		const app = makeApp(workspace, file);

		await playFile(app, workspace, file, "Play as audio with PodNotes");

		const stored = get(downloadedEpisodes)["local file"]?.[0];
		expect(stored).toMatchObject({
			title: "lecture",
			filePath: "Audio/lecture.mp4",
			mediaType: "audio",
			streamUrl: "app://resource/Audio/lecture.mp4?1",
		});
		expect(playing()).toMatchObject({
			title: "lecture",
			filePath: "Audio/lecture.mp4",
			mediaType: "audio",
		});
		expect(doc.media.tagName).toBe("AUDIO");
		expect(podnotes.navigation.current.expanded).toBe(true);
	});

	it("refreshes the stored local file when a same-basename video replaces audio", async () => {
		const audio = audioFile("Audio/lecture.mp3");
		const video = audioFile("Videos/lecture.mp4");
		const { workspace } = setupWorkspace([{}]);
		const app = makeApp(workspace, audio, video);

		await playFile(app, workspace, audio);
		await playFile(app, workspace, video, "Play as video with PodNotes");

		const stored = get(downloadedEpisodes)["local file"]?.[0];
		expect(stored).toMatchObject({
			title: "lecture",
			filePath: "Videos/lecture.mp4",
			mediaType: "video",
			streamUrl: "app://resource/Videos/lecture.mp4?1",
		});
		expect(playing()).toMatchObject({
			title: "lecture",
			filePath: "Videos/lecture.mp4",
			mediaType: "video",
		});
		expect(doc.media.src).toBe("app://resource/Videos/lecture.mp4?1");
	});

	it("plays a file renamed after it was registered under the title it was registered under", async () => {
		const notice = vi.spyOn(obsidian, "Notice");
		const file = audioFile("Audio/Intro.mp3");
		const { workspace } = setupWorkspace([{}]);
		const app = makeApp(workspace, file);
		downloadedEpisodes.set({
			"local file": [
				{
					title: "Clip One",
					description: "",
					content: "",
					podcastName: "local file",
					url: "[[Audio/Intro.mp3]]",
					streamUrl: "app://resource/Audio/Intro.mp3?0",
					filePath: "Audio/Intro.mp3",
					size: 1024,
				},
			],
		});
		playedEpisodes.set({
			"local file::Clip One": {
				title: "Clip One",
				podcastName: "local file",
				time: 42,
				duration: 600,
				finished: false,
			},
		});

		await playFile(app, workspace, file);

		const atItsPath = {
			title: "Clip One",
			filePath: "Audio/Intro.mp3",
			streamUrl: "app://resource/Audio/Intro.mp3?1",
		};
		expect(get(player.state)).toMatchObject({ episode: atItsPath, currentTime: 42 });
		expect(get(downloadedEpisodes)["local file"]).toMatchObject([atItsPath]);
		expect(notice).not.toHaveBeenCalled();
	});

	it.each(["outside.wav", "video.mp4"])("offers no playback for external file %s", (path) => {
		const { workspace } = setupWorkspace([{}]);
		// TExternalFile extends TFile. Even a matching vault path belongs to a different file.
		const external = Object.assign(audioFile(path), { getRealPath: () => "/outside/" + path });
		makeApp(workspace, audioFile("video.mp4"));
		getContextMenuHandler(podnotes);
		const menu = fakeMenu();
		workspace._fileMenuHandler?.(menu, external, "file-explorer-context-menu");

		expect(menu.items).toEqual([]);
	});

	it("excludes external audio even when the vault lookup returns that exact file", () => {
		const { workspace } = setupWorkspace([{}]);
		const external = Object.assign(audioFile("file:/outside.wav"), {
			getRealPath: () => "/outside.wav",
		});
		makeApp(workspace, external);
		getContextMenuHandler(podnotes);
		const menu = fakeMenu();
		workspace._fileMenuHandler?.(menu, external, "file-explorer-context-menu");

		expect(menu.items).toEqual([]);
	});

	it("does not offer the item for non-media files", () => {
		const { workspace } = setupWorkspace([{}]);
		const file = audioFile("Notes/page.md");
		makeApp(workspace, file);

		getContextMenuHandler(podnotes);
		const menu = fakeMenu();
		workspace._fileMenuHandler?.(menu, file, "file-explorer-context-menu");

		expect(menu.items.find((i) => i.title === "Play with PodNotes")).toBeUndefined();
	});

	it("reveals the existing player leaf instead of opening a new one (issue #84)", async () => {
		const existingLeaf = { id: "existing" };
		const { workspace, newLeaf } = setupWorkspace([existingLeaf]);
		const file = audioFile("Audio/already-open.mp3");
		const app = makeApp(workspace, file);

		await playFile(app, workspace, file);

		expect(workspace.getRightLeaf).not.toHaveBeenCalled();
		expect(newLeaf.setViewState).not.toHaveBeenCalled();
		expect(workspace.revealLeaf).toHaveBeenCalledWith(existingLeaf);
	});

	it("opens and reveals the player when no leaf is present (issue #84)", async () => {
		const { workspace, newLeaf } = setupWorkspace([]);
		const file = audioFile("Audio/closed-pane.mp3");
		const app = makeApp(workspace, file);

		await playFile(app, workspace, file);

		expect(workspace.getRightLeaf).toHaveBeenCalledWith(false);
		expect(newLeaf.setViewState).toHaveBeenCalledWith({
			type: VIEW_TYPE,
			active: true,
		});
		expect(workspace.revealLeaf).toHaveBeenCalledWith(newLeaf);
	});
});
