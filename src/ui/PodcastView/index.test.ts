// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile, type WorkspaceLeaf } from "obsidian";
import { LibraryStore } from "src/store";
import { DEFAULT_SETTINGS } from "src/constants";
import type PodNotes from "src/main";
import type { Episode } from "../../types/Episode";
import type { IPodNotesSettings } from "../../types/IPodNotesSettings";
import { NO_DEVICE } from "../../../tests/mocks/services";

const svelte = vi.hoisted(() => ({
	mount: vi.fn(() => ({ component: "podcast-view" })),
	unmount: vi.fn(),
}));

vi.mock("svelte", () => svelte);
vi.mock("./PodcastView.svelte", () => ({ default: {} }));

import { MainView } from ".";
import type { ShellServices } from "./context";
import { Navigation } from "./Navigation";

interface VaultListener {
	name: string;
	callback(...args: unknown[]): void;
}

function createVault() {
	const notes = new Set<string>();
	const listeners = new Set<VaultListener>();
	const vault = {
		notes,
		listeners,
		on(name: string, callback: (...args: unknown[]) => void) {
			const ref = { e: vault, name, callback };
			listeners.add(ref);
			return ref;
		},
		offref(ref: VaultListener) {
			listeners.delete(ref);
		},
		trigger(name: string, ...args: unknown[]) {
			for (const ref of listeners) if (ref.name === name) ref.callback(...args);
		},
		getFileByPath: (path: string) =>
			notes.has(path) ? Object.assign(Object.create(TFile.prototype), { path }) : null,
		getMarkdownFiles: () => [],
	};
	return vault;
}

function createView({ layoutReady = true }: { layoutReady?: boolean } = {}) {
	const plugin = {
		navigation: new Navigation(),
		settings: structuredClone(DEFAULT_SETTINGS),
		saveSettings: async () => {},
		device: () => NO_DEVICE,
	} as unknown as PodNotes;
	plugin.library = new LibraryStore(plugin);
	const view = new MainView({} as WorkspaceLeaf, plugin);
	const contentEl = document.createElement("div");
	const pending: Array<() => void> = [];
	const workspace = {
		layoutReady,
		requestSaveLayout: vi.fn(),
		onLayoutReady: (callback: () => void) =>
			workspace.layoutReady ? callback() : pending.push(callback),
		finishLayout() {
			workspace.layoutReady = true;
			for (const callback of pending.splice(0)) callback();
		},
	};
	const vault = createVault();
	// Its listeners work as the vault's do.
	const metadataCache = createVault();
	const app = { workspace, vault, metadataCache };
	Object.assign(view, { contentEl, app });
	Object.assign(plugin, { app });

	return { app, contentEl, plugin, view, workspace, vault, metadataCache };
}

function mountedServices(): ShellServices {
	return (
		svelte.mount.mock.calls[0] as unknown as [unknown, { props: { services: ShellServices } }]
	)[1].props.services;
}

async function openView(view: MainView): Promise<void> {
	await (view as unknown as { open(): Promise<void> }).open();
}

async function closeView(view: MainView): Promise<void> {
	await (view as unknown as { close(): Promise<void> }).close();
}

describe("MainView mounting", () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it("mounts the Svelte UI when Obsidian opens the view", async () => {
		const { contentEl, plugin, view } = createView();

		await openView(view);

		expect(svelte.mount).toHaveBeenCalledTimes(1);
		expect(svelte.mount).toHaveBeenCalledWith(expect.anything(), {
			target: contentEl,
			props: { services: expect.objectContaining({ navigation: plugin.navigation }) },
		});
	});

	it("gives its components the view's own key scope, the one Obsidian hands keys to", async () => {
		const { view } = createView();

		await openView(view);

		expect(view.scope).not.toBeNull();
		expect(mountedServices().scope).toBe(view.scope);
	});

	it("Save as note asks for the feed's transcript without the paid fallback; Transcribe uses the audio", async () => {
		const { plugin, view } = createView();
		const transcription = {
			transcribeCurrentEpisode: vi.fn(async () => {}),
			transcribeCurrentEpisodeFromAudio: vi.fn(),
		};
		Object.assign(plugin, { getTranscriptionService: () => transcription });
		await openView(view);

		mountedServices().saveTranscriptNote();
		mountedServices().transcribeFromAudio();

		expect(transcription.transcribeCurrentEpisode).toHaveBeenCalledExactlyOnceWith({
			paid: false,
		});
		expect(transcription.transcribeCurrentEpisodeFromAudio).toHaveBeenCalledExactlyOnceWith();
	});

	it("gives the view the plugin's settings, current through a toggle and an import", async () => {
		const { plugin, view } = createView();
		const settings = (autoQueue: boolean): IPodNotesSettings => ({
			...structuredClone(DEFAULT_SETTINGS),
			autoQueue,
		});
		plugin.settings = settings(true);
		plugin.library.settingsChanged();
		await openView(view);
		const seen: boolean[] = [];

		const stop = mountedServices().settings.subscribe(({ autoQueue }) => seen.push(autoQueue));
		plugin.settings.autoQueue = false;
		plugin.library.settingsChanged();
		plugin.settings = settings(true);
		plugin.library.load(plugin.settings);
		stop();

		expect(seen).toEqual([true, false, true]);
	});

	it("unmounts a mounted PodcastView", async () => {
		const { view } = createView();

		await openView(view);
		await closeView(view);

		expect(svelte.unmount).toHaveBeenCalledTimes(1);
	});
});

describe("MainView episode notes", () => {
	const episode = { title: "Episode One", podcastName: "Show" } as Episode;
	const notePath = "podcasts/Episode One.md";

	function createNotesView(options: { layoutReady?: boolean } = {}) {
		const created = createView(options);
		created.plugin.settings.note.path = "podcasts/{{title}}";
		return created;
	}

	function watchRow() {
		const shown: boolean[] = [];
		mountedServices().rowHasNote.subscribe((hasNote) => shown.push(hasNote(episode)));
		return shown;
	}

	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.clearAllMocks();
	});

	it("looks again when a note is created, deleted or renamed, not edited, until the view closes", async () => {
		const { view, vault } = createNotesView();
		await openView(view);
		const shown = watchRow();
		const change = (name: string, apply: () => void) => {
			apply();
			vault.trigger(name);
			vi.runAllTimers();
		};

		change("create", () => vault.notes.add(notePath));
		change("delete", () => vault.notes.delete(notePath));
		change("rename", () => vault.notes.add(notePath));
		change("modify", () => vault.notes.delete(notePath));
		await closeView(view);
		change("create", () => vault.notes.add(notePath));

		expect(shown).toEqual([false, true, false, true]);
	});

	it("looks again when a note's properties come to name a guid, not for other edits", async () => {
		const { view, vault, metadataCache } = createNotesView();
		const identified = { ...episode, guid: "ep-1", feedUrl: "https://show.test/feed.xml" };
		const note = Object.assign(Object.create(TFile.prototype), { path: "podcasts/Renamed.md" });
		let frontmatter: Record<string, unknown> = {};
		Object.assign(vault, { getMarkdownFiles: () => [note] });
		Object.assign(metadataCache, { getFileCache: () => ({ frontmatter }) });
		await openView(view);
		const shown: boolean[] = [];
		mountedServices().rowHasNote.subscribe((hasNote) => shown.push(hasNote(identified)));

		metadataCache.trigger("changed", note, "", { frontmatter: { tags: ["podcast"] } });
		vi.runAllTimers();
		frontmatter = { guid: "ep-1", feedUrl: identified.feedUrl };
		metadataCache.trigger("changed", note, "", { frontmatter });
		vi.runAllTimers();

		expect(shown).toEqual([false, true]);
	});

	it("looks again when the note path setting changes, until the view closes", async () => {
		const { plugin, view, vault } = createNotesView();
		await openView(view);
		const shown = watchRow();
		const setNotePath = (path: string) => {
			plugin.settings.note.path = path;
			plugin.library.settingsChanged();
			vi.runAllTimers();
		};

		vault.notes.add("elsewhere/Episode One.md");
		setNotePath("elsewhere/{{title}}");
		await closeView(view);
		setNotePath("podcasts/{{title}}");

		expect(shown).toEqual([false, true]);
	});

	it("looks again once the layout is ready, not for the files Obsidian reports while it loads the vault", async () => {
		const { view, vault, workspace } = createNotesView({ layoutReady: false });
		await openView(view);
		const shown = watchRow();

		vault.notes.add(notePath);
		vault.trigger("create");
		vi.runAllTimers();
		expect(shown).toEqual([false]);

		workspace.finishLayout();
		vi.runAllTimers();
		expect(shown).toEqual([false, true]);
	});

	it("leaves no vault listener when the view closes before the layout is ready", async () => {
		const { view, vault, workspace } = createNotesView({ layoutReady: false });
		await openView(view);

		await closeView(view);
		workspace.finishLayout();

		expect(vault.listeners.size).toBe(0);
	});

	it("looks once, after a burst of a thousand vault changes ends", async () => {
		const { view, vault } = createNotesView();
		await openView(view);
		const shown = watchRow();

		vault.notes.add(notePath);
		for (let index = 0; index < 1000; index++) {
			vault.trigger(["create", "delete", "rename"][index % 3] as string);
		}
		expect(shown).toEqual([false]);
		vi.runAllTimers();

		expect(shown).toEqual([false, true]);
	});

	it("drops a look that is still waiting when the view closes", async () => {
		const { view, vault } = createNotesView();
		await openView(view);
		const shown = watchRow();

		vault.notes.add(notePath);
		vault.trigger("create");
		await closeView(view);
		vi.runAllTimers();

		expect(shown).toEqual([false]);
	});
});

describe("MainView workspace state", () => {
	it("saves the open page and restores it in a new session", async () => {
		const first = createView();
		first.plugin.navigation.go({ kind: "feed", key: "Test Podcast" });
		first.plugin.navigation.expand();
		const saved = JSON.parse(JSON.stringify(first.view.getState()));

		const next = createView();
		await next.view.setState(saved, { history: false });

		expect(next.plugin.navigation.current).toEqual({
			page: { kind: "feed", key: "Test Podcast" },
			stack: [],
			expanded: false,
			scrollTop: 0,
		});
	});

	it.each([undefined, null, {}, { page: { kind: "feed" } }, { page: "queue" }])(
		"keeps the page for the saved state %j",
		async (state) => {
			const { plugin, view } = createView();
			plugin.navigation.go({ kind: "latest" });

			await view.setState(state, { history: false });

			expect(plugin.navigation.current.page).toEqual({ kind: "latest" });
			expect(plugin.navigation.current.stack).toHaveLength(1);
		},
	);

	it("asks Obsidian to save the layout when the page changes, until the view closes", async () => {
		const { plugin, view, workspace } = createView();
		await openView(view);

		plugin.navigation.expand();
		plugin.navigation.collapse();
		expect(workspace.requestSaveLayout).not.toHaveBeenCalled();
		plugin.navigation.go({ kind: "latest" });
		plugin.navigation.go({ kind: "latest" });
		expect(workspace.requestSaveLayout).toHaveBeenCalledTimes(1);

		await closeView(view);
		plugin.navigation.back();
		expect(workspace.requestSaveLayout).toHaveBeenCalledTimes(1);
	});
});
