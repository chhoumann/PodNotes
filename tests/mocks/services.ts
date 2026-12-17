import { App, Scope } from "obsidian";
import { vi } from "vitest";
import { DEFAULT_SETTINGS } from "src/constants";
import { PlayerController } from "src/player/PlayerController";
import type { Capture } from "src/services/CaptureService";
import { FeedRepository } from "src/services/FeedRepository";
import { FeedUrlRepository } from "src/services/FeedUrlRepository";
import { createLibraryActions } from "src/services/library";
import { writable, type Writable } from "svelte/store";
import type { Device } from "src/services/privateFeeds";
import { LibraryStore } from "src/store";
import type { Episode } from "src/types/Episode";
import type { IPodNotesSettings } from "src/types/IPodNotesSettings";
import type { ShellServices } from "src/ui/PodcastView/context";
import { Navigation } from "src/ui/PodcastView/Navigation";
import { PodcastSearch } from "src/ui/PodcastView/podcastSearch";
import { FakeDocument } from "./fakeMedia";
import { feedDocument, MemoryStorage } from "./feeds";

/**
 * Makes the leaf whose view has `scope` the active one, as focus or a press in it does
 * in Obsidian, which hands that scope every key. A view with no scope, as a new tab's,
 * leaves them to the app's scope.
 */
export function activateLeaf(app: App, scope: Scope | null): void {
	(app.workspace as unknown as { activeLeaf: { view: { scope: Scope | null } } }).activeLeaf = {
		view: { scope },
	};
}

/** A device with no private feeds and no local copies. */
export const NO_DEVICE: Device = { privateAddresses: new Map(), downloaded: () => undefined };

/** The library's host: the settings it writes into, and the save it asks for. */
export interface TestLibraryHost {
	settings: IPodNotesSettings;
	saveSettings: ReturnType<typeof vi.fn<() => Promise<void>>>;
}

/** A library of its own over `settings`, as main.ts creates the plugin's. */
export function createTestLibrary(
	settings: IPodNotesSettings = structuredClone(DEFAULT_SETTINGS),
): {
	library: LibraryStore;
	host: TestLibraryHost;
} {
	const host: TestLibraryHost = { settings, saveSettings: vi.fn(() => Promise.resolve()) };
	return { library: new LibraryStore(host), host };
}

export type TestServices = ShellServices & {
	readonly library: LibraryStore;
	readonly captureTimestamp: ReturnType<typeof vi.fn<() => Promise<Capture | null>>>;
	readonly openSettings: ReturnType<typeof vi.fn<() => void>>;
	readonly saveTranscriptNote: ReturnType<typeof vi.fn<() => void>>;
	readonly transcribeFromAudio: ReturnType<typeof vi.fn<() => void>>;
	readonly setAutoQueue: ReturnType<typeof vi.fn<(enabled: boolean) => void>>;
	readonly hasNote: ReturnType<typeof vi.fn<(episode: Episode) => boolean>>;
	readonly rowHasNote: Writable<(episode: Episode) => boolean>;
	readonly online: Writable<boolean>;
};

/**
 * The plugin services a view gets, with a real player over a fake media
 * element, an empty library of its own, and a feed repository that follows
 * the library's `savedFeeds` until `dispose`. `actions` changes that library.
 */
export function createTestServices(
	overrides: Partial<
		Omit<
			TestServices,
			| "captureTimestamp"
			| "openSettings"
			| "saveTranscriptNote"
			| "transcribeFromAudio"
			| "setAutoQueue"
			| "hasNote"
		>
	> = {},
): {
	services: TestServices;
	doc: FakeDocument;
	dispose(): void;
} {
	const doc = new FakeDocument();
	const settings = structuredClone(DEFAULT_SETTINGS);
	const app = new App();
	const library = overrides.library ?? createTestLibrary(settings).library;
	const player = new PlayerController(doc.asPlayerDocument(), {
		settings,
		app: { vault: {} as never },
		library,
		checkpoint: (update) => update(),
		saveSettings: () => Promise.resolve(),
	});
	const feeds = new FeedRepository({
		load: async () => feedDocument("", []),
		resolveUrl: (feed) => feed.url,
		storage: new MemoryStorage(),
		now: Date.now,
	});
	const online = writable(true);
	const scope = new Scope(app.scope);
	// The view's leaf is active, as after a press in it.
	activateLeaf(app, scope);
	const services = {
		app,
		scope,
		api: { skipBackward: vi.fn(), skipForward: vi.fn() } as never,
		player,
		feeds,
		navigation: new Navigation(),
		library,
		actions: createLibraryActions({
			app,
			library,
			feeds,
			feedUrls: new FeedUrlRepository(app.secretStorage),
			online,
		}),
		search: new PodcastSearch(feeds, online),
		online,
		settings: library.settings,
		captureTimestamp: vi.fn(async () => null),
		openSettings: vi.fn(),
		saveTranscriptNote: vi.fn(),
		transcribeFromAudio: vi.fn(),
		setAutoQueue: vi.fn((enabled: boolean) => {
			settings.autoQueue = enabled;
			library.settingsChanged();
		}),
		hasNote: vi.fn(() => false),
		rowHasNote: writable(() => false),
		device: () => NO_DEVICE,
		pickVaultMedia: vi.fn(),
		importOPML: vi.fn(async () => {}),
		notes: { open: vi.fn(), create: vi.fn() },
		feedNotes: { find: vi.fn(() => null), open: vi.fn(), create: vi.fn() },
		downloads: { add: vi.fn(), remove: vi.fn() },
		...overrides,
	} as TestServices;
	const unsubscribe = services.library.savedFeeds.subscribe((saved) =>
		services.feeds.setSubscriptions(saved),
	);
	return {
		services,
		doc,
		dispose: unsubscribe,
	};
}
