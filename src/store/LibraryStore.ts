import { get, writable, type Readable, type Unsubscriber, type Writable } from "svelte/store";
import {
	DEFAULT_EPISODE_LIST_LIMIT,
	FAVORITES_SETTINGS,
	LOCAL_FILES_SETTINGS,
	QUEUE_SETTINGS,
} from "src/constants";
import type { IPodNotesSettings } from "src/types/IPodNotesSettings";
import type { Playlist } from "src/types/Playlist";
import type { PodcastFeed } from "src/types/PodcastFeed";
import { sanitizeEpisodeListLimit } from "src/utility/episodeListLimit";
import { downloadsStore } from "./downloads";
import { recordStore } from "./recordStore";
import { playedEpisodesStore, projectLocalFiles, queueStore } from "./slices";

/** The plugin, as the library reads and saves its settings. `settings` can be replaced. */
export interface LibraryHost {
	readonly settings: IPodNotesSettings;
	saveSettings(): Promise<void>;
}

export type PlayerSettings = Partial<Pick<IPodNotesSettings, "currentEpisode" | "defaultVolume">>;

/**
 * One slice's rule for writing into settings. The value type is erased so one loop
 * drives every slice; `slice` captures it.
 */
interface Binding {
	subscribe: (handler: (value: unknown) => void) => Unsubscriber;
	apply: (settings: IPodNotesSettings, value: unknown) => void;
	shouldPersist?: (settings: IPodNotesSettings, value: unknown) => boolean;
}

function slice<T>(
	store: Readable<T>,
	apply: (settings: IPodNotesSettings, value: T) => void,
	shouldPersist?: (settings: IPodNotesSettings, value: T) => boolean,
): Binding {
	return { subscribe: store.subscribe, apply, shouldPersist } as Binding;
}

/**
 * The user's library: the one owner of the persisted collections in `settings`.
 *
 * `settings` (the plugin's) is what data.json holds. A slice's change is written
 * into it and saved here, and `load` is the only way settings reach the slices: at
 * startup, when a sync is merged in, and when an import is applied or rolled back.
 * The Local files playlist holds the downloaded episodes: only its fields a newer
 * version added come from settings.
 */
export class LibraryStore {
	readonly savedFeeds = recordStore<PodcastFeed>();
	readonly playlists = recordStore<Playlist>();
	readonly favorites = writable<Playlist>({ ...FAVORITES_SETTINGS, episodes: [] });
	readonly queue = queueStore();
	readonly playedEpisodes = playedEpisodesStore();
	readonly downloadedEpisodes = downloadsStore();
	readonly localFiles: Readable<Playlist>;
	readonly hidePlayedEpisodes = writable<boolean>(false);
	/**
	 * How many of each feed's newest episodes Latest episodes keeps (#114). The settings
	 * tab writes the setting itself, since changing it also rebuilds that list.
	 */
	readonly episodeListLimit = writable<number>(DEFAULT_EPISODE_LIST_LIMIT);
	/** The settings, current through a settings change, an import, and a merged sync. */
	readonly settings: Readable<IPodNotesSettings>;

	private readonly settingsStore: Writable<IPodNotesSettings>;
	private readonly localFilesStore = writable<Playlist>({
		...LOCAL_FILES_SETTINGS,
		episodes: [],
	});
	private readonly playerRecorders = new Set<(written: PlayerSettings) => void>();
	private readonly bindings: Binding[];
	private unsubscribers: Unsubscriber[] = [];

	constructor(private readonly host: LibraryHost) {
		const localFiles = this.localFilesStore;
		this.localFiles = { subscribe: localFiles.subscribe };
		this.settingsStore = writable(host.settings);
		this.settings = { subscribe: this.settingsStore.subscribe };
		this.bindings = [
			slice(this.playedEpisodes, (settings, value) => {
				settings.playedEpisodes = value;
			}),
			slice(this.savedFeeds, (settings, value) => {
				settings.savedFeeds = value;
			}),
			slice(this.playlists, (settings, value) => {
				settings.playlists = value;
			}),
			// The built-in playlists force their canonical name/icon on save so a renamed
			// or malformed persisted value can't drift the playlist's identity.
			slice(this.queue, (settings, value) => {
				settings.queue = { ...value, ...QUEUE_SETTINGS };
			}),
			slice(this.favorites, (settings, value) => {
				settings.favorites = { ...value, ...FAVORITES_SETTINGS };
			}),
			// Older versions read the playlist from data.json, so it is still written there.
			slice(this.localFiles, (settings, value) => {
				settings.localFiles = { ...value, ...LOCAL_FILES_SETTINGS };
			}),
			slice(this.downloadedEpisodes, (settings, value) => {
				settings.downloadedEpisodes = value;
			}),
			slice(
				this.hidePlayedEpisodes,
				(settings, value) => {
					settings.hidePlayedEpisodes = value;
				},
				// A primitive store: a no-op write would still churn saveSettings, so only
				// persist a genuine change.
				(settings, value) => settings.hidePlayedEpisodes !== value,
			),
		];

		this.load(host.settings);
		this.unsubscribers = [
			// Svelte calls each subscriber at once, so this also projects the loaded downloads.
			// An unchanged playlist is not set again: Svelte would notify, and save, anyway.
			this.downloadedEpisodes.subscribe((downloaded) => {
				const current = get(localFiles);
				const next = projectLocalFiles(downloaded, current);
				if (next !== current) localFiles.set(next);
			}),
			// Svelte fires each subscription immediately, so the settings are backfilled on
			// bind; saveSettings() does nothing until the plugin is ready.
			...this.bindings.map((binding) =>
				binding.subscribe((value) => {
					const { settings } = this.host;
					if (binding.shouldPersist && !binding.shouldPersist(settings, value)) return;
					binding.apply(settings, value);
					void this.host.saveSettings();
				}),
			),
		];
	}

	/** Sets every slice from `settings`, and tells views the settings changed. */
	load(
		settings: IPodNotesSettings,
		playedEpisodes: IPodNotesSettings["playedEpisodes"] = settings.playedEpisodes,
	): void {
		// Before downloads, which project their episodes into it.
		this.localFilesStore.set(settings.localFiles);
		this.playedEpisodes.set(playedEpisodes);
		this.savedFeeds.set(settings.savedFeeds);
		this.playlists.set(settings.playlists);
		this.queue.set(settings.queue);
		this.favorites.set(settings.favorites);
		this.downloadedEpisodes.set(settings.downloadedEpisodes);
		this.hidePlayedEpisodes.set(settings.hidePlayedEpisodes);
		this.episodeListLimit.set(settings.episodeListLimit);
		this.settingsChanged();
	}

	/** Tells views about a change to settings that no slice holds, such as a toggle. */
	settingsChanged(): void {
		this.settingsStore.set(this.host.settings);
	}

	/**
	 * The player writes the episode it selects and its volume into settings itself,
	 * not through a slice. An import in progress also tracks them in its rollback snapshot.
	 */
	writePlayerSettings(written: PlayerSettings): void {
		Object.assign(this.host.settings, written);
		for (const record of this.playerRecorders) record(structuredClone(written));
		void this.host.saveSettings();
	}

	/**
	 * Keep the rollback snapshot current until the import starts setting slices.
	 * A user change can match the candidate exactly, such as playing an episode
	 * that the import also removes from the queue. A sync publication, however,
	 * emits the candidate itself along with the external edits handled by the merge.
	 */
	trackImportChanges(previous: IPodNotesSettings, isPublishing: () => boolean): Unsubscriber {
		const bindings = [
			...this.bindings,
			slice(this.episodeListLimit, (settings, value) => {
				settings.episodeListLimit = sanitizeEpisodeListLimit(value);
			}),
		];
		const unsubscribers = bindings.map((binding) => {
			let initial = true;
			return binding.subscribe((value) => {
				if (!initial && !isPublishing()) binding.apply(previous, structuredClone(value));
				initial = false;
			});
		});
		const recordPlayerWrite = (written: PlayerSettings) => Object.assign(previous, written);
		this.playerRecorders.add(recordPlayerWrite);
		return () => {
			for (const unsubscribe of unsubscribers) unsubscribe();
			this.playerRecorders.delete(recordPlayerWrite);
		};
	}

	/** Stops writing slices into settings. */
	dispose(): void {
		for (const unsubscribe of this.unsubscribers) unsubscribe();
		this.unsubscribers = [];
	}
}
