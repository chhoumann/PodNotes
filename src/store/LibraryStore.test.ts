import { get } from "svelte/store";
import { describe, expect, test } from "vitest";
import { DEFAULT_SETTINGS, QUEUE_SETTINGS } from "src/constants";
import type DownloadedEpisode from "src/types/DownloadedEpisode";
import type { Episode } from "src/types/Episode";
import type { IPodNotesSettings } from "src/types/IPodNotesSettings";
import { createTestLibrary } from "../../tests/mocks/services";

const episode = (title: string, podcastName = "Show"): Episode => ({
	title,
	podcastName,
	streamUrl: `https://cdn.example.com/${title}.mp3`,
	url: "",
	description: "",
	content: "",
});
const download = (title: string, podcastName = "Show"): DownloadedEpisode => ({
	...episode(title, podcastName),
	filePath: `${podcastName}/${title}.mp3`,
	size: 1,
});

/** The library a plugin creates from `saved`, past its first writes into settings. */
function loaded(saved: Partial<IPodNotesSettings> = {}) {
	const created = createTestLibrary({ ...structuredClone(DEFAULT_SETTINGS), ...saved });
	created.host.saveSettings.mockClear();
	return created;
}

describe("LibraryStore", () => {
	test("starts from the settings it is given", () => {
		const { library } = loaded({
			queue: { ...QUEUE_SETTINGS, episodes: [episode("Queued")] },
			hidePlayedEpisodes: true,
			episodeListLimit: 20,
		});

		expect(get(library.queue).episodes.map(({ title }) => title)).toEqual(["Queued"]);
		expect(get(library.hidePlayedEpisodes)).toBe(true);
		expect(get(library.episodeListLimit)).toBe(20);
	});

	test("writes a slice's change into the settings data.json holds, and saves", () => {
		const { library, host } = loaded();

		library.queue.add(episode("A"));
		library.playedEpisodes.markAsPlayed(episode("A"));

		expect(host.settings.queue.episodes.map(({ title }) => title)).toEqual(["A"]);
		expect(host.settings.playedEpisodes["Show::A"]).toMatchObject({ finished: true });
		expect(host.saveSettings).toHaveBeenCalledTimes(2);
	});

	test("keeps the built-in playlists' names in settings whatever a slice holds", () => {
		const { library, host } = loaded();

		library.queue.set({ ...QUEUE_SETTINGS, name: "Renamed", episodes: [] });

		expect(host.settings.queue.name).toBe(QUEUE_SETTINGS.name);
	});

	test("load replaces every slice with the settings a sync or an import brings, and tells views", () => {
		const { library, host } = loaded();
		const seen: IPodNotesSettings[] = [];
		const stop = library.settings.subscribe((settings) => seen.push(settings));
		const synced = {
			...structuredClone(DEFAULT_SETTINGS),
			savedFeeds: {
				Synced: { title: "Synced", url: "https://synced.test/feed", artworkUrl: "" },
			},
			favorites: { ...DEFAULT_SETTINGS.favorites, episodes: [episode("Loved")] },
		};
		host.settings = synced;

		library.load(synced);
		stop();

		expect(Object.keys(get(library.savedFeeds))).toEqual(["Synced"]);
		expect(get(library.favorites).episodes.map(({ title }) => title)).toEqual(["Loved"]);
		expect(seen.at(-1)).toBe(synced);
	});

	test("lists the downloads as Local files, and writes that list where older versions read it", () => {
		const { library, host } = loaded();

		library.downloadedEpisodes.addEpisode(episode("Kept"), "Show/Kept.mp3", 1);

		expect(get(library.localFiles).episodes.map(({ title }) => title)).toEqual(["Kept"]);
		expect(host.settings.localFiles.episodes.map(({ title }) => title)).toEqual(["Kept"]);
	});

	test("lists no stale Local files a synced file carries, and keeps the fields a newer version added", () => {
		const { library, host } = loaded({
			downloadedEpisodes: { Show: [download("Kept")] },
		});
		const synced = {
			...structuredClone(host.settings),
			localFiles: {
				...host.settings.localFiles,
				episodes: [download("Gone")],
				futureField: "kept",
			},
		};
		host.settings = synced;

		library.load(synced);

		expect(get(library.localFiles).episodes.map(({ title }) => title)).toEqual(["Kept"]);
		expect(host.settings.localFiles).toMatchObject({ futureField: "kept" });
		expect(host.settings.localFiles.episodes.map(({ title }) => title)).toEqual(["Kept"]);
	});

	test("records what the player selects into the settings and saves it", () => {
		const { library, host } = loaded();

		library.writePlayerSettings({ currentEpisode: episode("Now"), defaultVolume: 0.3 });

		expect(host.settings).toMatchObject({
			currentEpisode: { title: "Now" },
			defaultVolume: 0.3,
		});
		expect(host.saveSettings).toHaveBeenCalledOnce();
	});

	test("an import's rollback snapshot keeps the user's changes but not a sync's", () => {
		const { library } = loaded();
		const previous = structuredClone(DEFAULT_SETTINGS);
		let publishing = false;
		const stop = library.trackImportChanges(previous, () => publishing);

		library.queue.add(episode("Mine"));
		library.writePlayerSettings({ defaultVolume: 0.2 });
		publishing = true;
		library.favorites.update((list) => ({ ...list, episodes: [episode("Synced")] }));
		publishing = false;
		stop();
		library.queue.add(episode("After"));

		expect(previous.queue.episodes.map(({ title }) => title)).toEqual(["Mine"]);
		expect(previous.defaultVolume).toBe(0.2);
		expect(previous.favorites.episodes).toEqual([]);
	});

	test("writes nothing into settings once disposed", () => {
		const { library, host } = loaded();
		library.dispose();

		library.queue.set({ ...QUEUE_SETTINGS, episodes: [episode("Late")] });

		expect(host.settings.queue.episodes).toEqual([]);
		expect(host.saveSettings).not.toHaveBeenCalled();
	});
});
