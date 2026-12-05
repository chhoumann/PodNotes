import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "src/constants";
import type DownloadedEpisode from "src/types/DownloadedEpisode";
import type { Episode } from "src/types/Episode";
import type { IPodNotesSettings } from "src/types/IPodNotesSettings";
import type { Playlist } from "src/types/Playlist";
import {
	decodePodNotesData,
	encodePodNotesData,
	PODNOTES_DATA_SCHEMA_VERSION,
	PodNotesDataError,
} from "./podNotesData";
import released2211 from "../../tests/fixtures/persistence/released-2.21.1.json";
import released2240 from "../../tests/fixtures/persistence/released-2.24.0.json";

const episodeDate = new Date("2024-03-01T10:05:03.000Z");

function episode(title: string): Episode {
	return {
		title,
		streamUrl: `https://example.com/${title}.mp3`,
		url: `https://example.com/${title}`,
		description: `${title} description`,
		content: `${title} content`,
		podcastName: "Test Podcast",
		episodeDate,
	};
}

function isEpisodeRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && "streamUrl" in value;
}

function playlist(name: string, item: Episode): Playlist {
	return {
		name,
		icon: "list",
		episodes: [item],
		currentEpisode: item,
		shouldEpisodeRemoveAfterPlay: false,
		shouldRepeat: false,
	};
}

function settingsWithEveryEpisodeContainer(): IPodNotesSettings {
	const current = episode("Current");
	const queued = episode("Queued");
	const favorite = episode("Favorite");
	const local = { ...episode("Local"), filePath: "Podcasts/local.mp3" };
	const custom = episode("Custom");
	const downloaded = {
		...episode("Downloaded"),
		filePath: "Podcasts/downloaded.mp3",
		size: 42,
	} satisfies DownloadedEpisode;

	return {
		...structuredClone(DEFAULT_SETTINGS),
		currentEpisode: current,
		queue: playlist("Queue", queued),
		favorites: playlist("Favorites", favorite),
		localFiles: playlist("Local Files", local),
		playlists: { Custom: playlist("Custom", custom) },
		downloadedEpisodes: { "Test Podcast": [downloaded] },
	};
}

function decodeFeedCacheAs2211(value: unknown): { enabled: boolean; ttlHours: number } {
	const record =
		typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {};
	const { enabled, ttlHours } = record;
	return {
		enabled: typeof enabled === "boolean" ? enabled : true,
		ttlHours:
			typeof ttlHours === "number" && Number.isFinite(ttlHours) && ttlHours > 0
				? ttlHours
				: 6,
	};
}

describe("PodNotes data schema", () => {
	it.each([
		["query", "https://private.example/feed?auth=ENCODE_SENTINEL"],
		["path", "https://show.supercast.com/feeds/ENCODE_SENTINEL"],
	])(
		"puts no private feed address with a %s secret in data.json, from the first encode and without a device secret",
		(_secret, rawUrl) => {
			const sentinel = "ENCODE_SENTINEL";
			const item = { ...episode("Private"), url: rawUrl, feedUrl: rawUrl };
			const history = {
				title: item.title,
				podcastName: item.podcastName,
				time: 12,
				duration: 180,
				finished: false,
				episode: item,
			};
			const settings = {
				...structuredClone(DEFAULT_SETTINGS),
				currentEpisode: item,
				queue: playlist("Queue", item),
				favorites: playlist("Favorites", item),
				localFiles: playlist("Local files", { ...item, streamUrl: "audio.mp3" }),
				playlists: { Custom: playlist("Custom", item) },
				downloadedEpisodes: {
					"Test Podcast": [{ ...item, filePath: "audio.mp3", size: 42 }],
				},
				playedEpisodes: { "Test Podcast::Private": history },
			} satisfies IPodNotesSettings;
			settings.queue.episodes[0] = {
				...item,
				sourceFeed: rawUrl,
				description: `<p>Subscribe: <a href="${rawUrl}">your feed</a></p>`,
			} as Episode;
			const unknownFields = {
				libraryId: "library",
				nextVersion: { lastEpisode: item, note: `Moved from ${rawUrl} today` },
			};
			const before = structuredClone({ settings, unknownFields });

			const encoded = encodePodNotesData(settings, unknownFields);

			expect(JSON.stringify(encoded)).not.toContain(sentinel);
			expect(encoded.queue.episodes[0].sourceFeed).toBe(
				"podnotes-private-feed:Test%20Podcast",
			);
			expect(encoded.queue.episodes[0].description).toBe(
				'<p>Subscribe: <a href="podnotes-private-feed:Test%20Podcast">your feed</a></p>',
			);
			expect(encoded.nextVersion).toEqual({
				lastEpisode: {
					...item,
					url: "podnotes-private-feed:Test%20Podcast",
					feedUrl: "podnotes-private-feed:Test%20Podcast",
				},
				note: "Moved from podnotes-private-feed:Test%20Podcast today",
			});
			expect(encoded.currentEpisode?.feedUrl).toBe("podnotes-private-feed:Test%20Podcast");
			for (const list of [
				encoded.queue,
				encoded.favorites,
				encoded.localFiles,
				encoded.playlists.Custom,
			]) {
				expect(list.episodes).toHaveLength(1);
				expect(list.episodes[0]).toMatchObject({
					title: item.title,
					url: "podnotes-private-feed:Test%20Podcast",
					feedUrl: "podnotes-private-feed:Test%20Podcast",
				});
				expect(list.currentEpisode?.feedUrl).toBe("podnotes-private-feed:Test%20Podcast");
			}
			expect(encoded.queue.episodes[0].streamUrl).toBe(item.streamUrl);
			expect(encoded.downloadedEpisodes["Test Podcast"][0].filePath).toBe("audio.mp3");
			expect(encoded.playedEpisodes["Test Podcast::Private"].time).toBe(12);
			expect({ settings, unknownFields }).toEqual(before);
		},
	);

	it("keeps signed media and an episode's own tokened link of a private feed's episode", () => {
		const signed = {
			...episode("Signed"),
			streamUrl: "https://media.example/ep.mp3?sig=MEDIA&token=MEDIA",
			url: "https://private.example/post?token=ARTICLE",
			artworkUrl: "https://media.example/art.jpg?signature=ART",
			chaptersUrl: "https://media.example/chapters.json?key=CHAPTERS",
			feedUrl: "https://private.example/feed?auth=FEED",
		};
		const settings = { ...structuredClone(DEFAULT_SETTINGS), currentEpisode: signed };

		const encoded = encodePodNotesData(settings);

		expect(encoded.currentEpisode).toEqual({
			...signed,
			episodeDate: episodeDate.toISOString(),
			feedUrl: "podnotes-private-feed:Test%20Podcast",
		});
	});

	it("keeps distinct resource URLs that share a private feed address prefix, including quoted links", () => {
		const feedUrl = "https://private.example/resource?token=FEED_TOKEN";
		const streamUrl = `${feedUrl}_DISTINCT_MEDIA_SIGNATURE&kind=audio`;
		const item = {
			...episode("Private"),
			feedUrl,
			streamUrl,
			artworkUrl: `${feedUrl}.`,
			chaptersUrl: `${feedUrl}&sig=CHAPTERS`,
			url: `${feedUrl}&token=ARTICLE`,
			description: `<a href="${streamUrl}">Audio</a> Feed: "${feedUrl}"`,
		};
		const encoded = encodePodNotesData({
			...structuredClone(DEFAULT_SETTINGS),
			currentEpisode: item,
		});
		expect(encoded.currentEpisode).toEqual({
			...item,
			episodeDate: episodeDate.toISOString(),
			feedUrl: "podnotes-private-feed:Test%20Podcast",
			description: `<a href="${streamUrl}">Audio</a> Feed: "podnotes-private-feed:Test%20Podcast"`,
		});
	});

	it.each([
		["See URL.", "See PLACEHOLDER."],
		["See URL, then listen.", "See PLACEHOLDER, then listen."],
		["[Feed](URL)", "[Feed](PLACEHOLDER)"],
		["See URL; listen next.", "See PLACEHOLDER; listen next."],
		["URL#section", "PLACEHOLDER"],
	])("puts no private feed address in data.json when quoted as %s", (template, expected) => {
		const feedUrl = "https://private.example/feed?auth=PUNCTUATION_SENTINEL";
		const item = {
			...episode("Private"),
			feedUrl,
			description: template.replace("URL", feedUrl),
		};
		const encoded = encodePodNotesData({
			...structuredClone(DEFAULT_SETTINGS),
			currentEpisode: item,
		});
		expect(encoded.currentEpisode?.description).toBe(
			expected.replace("PLACEHOLDER", "podnotes-private-feed:Test%20Podcast"),
		);
		expect(JSON.stringify(encoded)).not.toContain("PUNCTUATION_SENTINEL");
	});

	it("puts no private feed address in data.json object keys without losing unknown entries", () => {
		const feedUrl = "https://private.example/feed?token=KEY_SENTINEL";
		const item = { ...episode("Private"), feedUrl };
		const raw = {
			...encodePodNotesData(DEFAULT_SETTINGS),
			futureByFeed: JSON.parse(
				JSON.stringify({ [feedUrl]: item, ["__proto__"]: { keep: true } }),
			),
		};
		const decoded = decodePodNotesData(raw);
		const encoded = encodePodNotesData(decoded.settings, decoded.unknownFields);
		expect(JSON.stringify(encoded)).not.toContain("KEY_SENTINEL");
		expect(encoded.futureByFeed).toEqual({
			["podnotes-private-feed:Test%20Podcast"]: {
				...item,
				feedUrl: "podnotes-private-feed:Test%20Podcast",
				episodeDate: episodeDate.toISOString(),
			},
			["__proto__"]: { keep: true },
		});
		expect(JSON.stringify(raw)).toContain("KEY_SENTINEL");
	});

	it("refuses colliding private feed keys instead of overwriting preserved data", () => {
		const feedUrl = "https://private.example/feed?token=COLLISION";
		const settings = {
			...structuredClone(DEFAULT_SETTINGS),
			currentEpisode: { ...episode("Private"), feedUrl },
		};
		expect(() =>
			encodePodNotesData(settings, {
				futureByFeed: {
					[feedUrl]: { keep: "first" },
					["podnotes-private-feed:Test%20Podcast"]: { keep: "second" },
				},
			}),
		).toThrow("Private feed address protection would overwrite a saved field.");
	});

	it("loads fresh data as independent deep-cloned defaults", () => {
		const first = decodePodNotesData(undefined);
		const second = decodePodNotesData(null);

		expect(first.sourceVersion).toBe(0);
		expect(first.warnings).toEqual([]);
		expect(first.settings).toEqual(DEFAULT_SETTINGS);
		first.settings.queue.episodes.push(episode("Mutation"));
		first.settings.savedFeeds.Modified = {
			title: "Modified",
			url: "https://example.com/feed.xml",
			artworkUrl: "",
		};

		expect(DEFAULT_SETTINGS.queue.episodes).toEqual([]);
		expect(DEFAULT_SETTINGS.savedFeeds).toEqual({});
		expect(second.settings.queue.episodes).toEqual([]);
	});

	it("gives each new install its own library id, sorting after earlier installs and every unmarked library", () => {
		vi.spyOn(crypto, "randomUUID")
			.mockReturnValueOnce("ffffffff-ffff-4fff-bfff-ffffffffffff")
			.mockReturnValue("00000000-0000-4000-8000-000000000000");
		vi.setSystemTime(new Date("2026-10-11T09:00:00.000Z"));
		const [earlier, sameInstant] = [decodePodNotesData(null), decodePodNotesData(undefined)];
		vi.setSystemTime(new Date("2026-10-11T10:00:00.000Z"));
		const later = decodePodNotesData(null);
		vi.useRealTimers();
		vi.restoreAllMocks();
		const [earlierId, sameInstantId, laterId] = [earlier, sameInstant, later].map(
			({ unknownFields }) => unknownFields.libraryId,
		);

		expect([earlierId, sameInstantId, laterId]).toEqual(Array(3).fill(expect.any(String)));
		expect(sameInstantId).not.toBe(earlierId);
		expect(["", earlierId, laterId].sort()).toEqual(["", earlierId, laterId]);
		expect(encodePodNotesData(later.settings, later.unknownFields).libraryId).toBe(laterId);
	});

	it.each([
		["names none", undefined, ""],
		["names one that is not text", 7, ""],
		["names one", "2026-10-11T09:00:00.000Z 0b9d", "2026-10-11T09:00:00.000Z 0b9d"],
	])(
		"keeps the library id of a file that %s for the save to write back",
		(_, libraryId, kept) => {
			const file = JSON.parse(
				JSON.stringify({ ...encodePodNotesData(DEFAULT_SETTINGS), libraryId }),
			);
			const decoded = decodePodNotesData(file);

			expect(encodePodNotesData(decoded.settings, decoded.unknownFields).libraryId).toBe(
				kept,
			);
		},
	);

	it("round-trips every persisted episode container with canonical dates", () => {
		const settings = settingsWithEveryEpisodeContainer();
		const persisted = encodePodNotesData(settings);
		const json = JSON.parse(JSON.stringify(persisted)) as Record<string, unknown>;
		const decoded = decodePodNotesData(json);

		expect(persisted.schemaVersion).toBe(PODNOTES_DATA_SCHEMA_VERSION);
		expect((persisted.currentEpisode as Record<string, unknown>).episodeDate).toBe(
			episodeDate.toISOString(),
		);
		expect(decoded.sourceVersion).toBe(2);
		expect(decoded.changed).toBe(false);
		expect(decoded.settings.currentEpisode?.episodeDate).toEqual(episodeDate);
		expect(decoded.settings.queue.episodes[0].episodeDate).toEqual(episodeDate);
		expect(decoded.settings.queue.currentEpisode?.episodeDate).toEqual(episodeDate);
		expect(decoded.settings.favorites.episodes[0].episodeDate).toEqual(episodeDate);
		expect(decoded.settings.localFiles.episodes[0].episodeDate).toEqual(episodeDate);
		expect(decoded.settings.playlists.Custom.episodes[0].episodeDate).toEqual(episodeDate);
		expect(decoded.settings.playlists.Custom.currentEpisode?.episodeDate).toEqual(episodeDate);
		expect(decoded.settings.downloadedEpisodes["Test Podcast"][0].episodeDate).toEqual(
			episodeDate,
		);
		expect(decoded.settings.localFiles.episodes[0]).toMatchObject({
			filePath: "Podcasts/local.mp3",
		});
	});

	it("keeps a valid media type or virtual flag an object inherits or hides from enumeration", () => {
		const inherited = Object.assign(
			Object.create({ mediaType: "video" }) as Episode,
			episode("Inherited"),
		);
		const hidden = episode("Hidden");
		Object.defineProperty(hidden, "mediaType", { value: "video", enumerable: false });
		const virtualList = Object.assign(
			Object.create({ isVirtual: true }) as Playlist,
			playlist("Virtual", episode("Listed")),
		);
		const settings = structuredClone(DEFAULT_SETTINGS);

		const persisted = encodePodNotesData({
			...settings,
			currentEpisode: inherited,
			queue: { ...settings.queue, episodes: [hidden] },
			playlists: { Virtual: virtualList },
		});

		expect((persisted.currentEpisode as Record<string, unknown>).mediaType).toBe("video");
		expect((persisted.queue as Playlist).episodes[0].mediaType).toBe("video");
		expect((persisted.playlists as Record<string, Playlist>).Virtual.isVirtual).toBe(true);
	});

	it("migrates valid legacy values through the existing repair rules", () => {
		const decoded = decodePodNotesData({
			defaultPlaybackRate: 99,
			episodeListLimit: 0,
			skipBackwardLength: null,
			download: { path: "" },
			note: { path: "", template: "" },
			transcript: { path: "custom.md", template: "{{transcript}}" },
			feedNote: { path: "custom-feed.md" },
		});

		expect(decoded.sourceVersion).toBe(0);
		expect(decoded.settings.defaultPlaybackRate).toBe(4);
		expect(decoded.settings.episodeListLimit).toBe(DEFAULT_SETTINGS.episodeListLimit);
		expect(decoded.settings.skipBackwardLength).toBe(DEFAULT_SETTINGS.skipBackwardLength);
		expect(decoded.settings.download.path).toBe(DEFAULT_SETTINGS.download.path);
		expect(decoded.settings.note).toEqual(DEFAULT_SETTINGS.note);
		expect(decoded.settings.transcript).toEqual({
			path: "custom.md",
			template: "{{transcript}}",
			provider: "elevenlabs",
			model: "",
			serverUrl: "",
			paragraphLength: "default",
			diarization: { enabled: false, speakerTemplate: "**{{speaker}}:** " },
		});
		expect(decoded.settings.feedNote).toEqual({
			path: "custom-feed.md",
			template: DEFAULT_SETTINGS.feedNote.template,
		});
	});

	it("preserves an intentionally disabled note feature from schema v1 and on v2 save", () => {
		const decoded = decodePodNotesData({
			schemaVersion: 1,
			note: { path: "", template: "" },
		});
		const persisted = encodePodNotesData(decoded.settings);

		expect(decoded.settings.note).toEqual({ path: "", template: "" });
		expect(persisted.note).toEqual({ path: "", template: "" });
	});

	it("extracts legacy plaintext credentials without putting them in runtime settings", () => {
		const decoded = decodePodNotesData({
			schemaVersion: 1,
			openAIApiKey: "  sk-legacy  ",
			diarizationApiKey: "dg-legacy",
		});

		expect(decoded.legacySecrets).toEqual({ openAI: "sk-legacy", deepgram: "dg-legacy" });
		expect(decoded.settings).not.toHaveProperty("openAIApiKey");
		expect(decoded.settings).not.toHaveProperty("diarizationApiKey");
		expect(decoded.unknownFields).not.toHaveProperty("openAIApiKey");
		expect(decoded.unknownFields).not.toHaveProperty("diarizationApiKey");
	});

	it("retires plaintext fields even if they appear in v2 data", () => {
		const decoded = decodePodNotesData({
			schemaVersion: 2,
			openAIApiKey: "must-not-survive",
			diarizationApiKey: "must-not-survive",
		});
		const persisted = encodePodNotesData(decoded.settings, decoded.unknownFields);

		expect(decoded.legacySecrets).toEqual({});
		expect(decoded.retiredPlaintextPresent).toBe(true);
		expect(decoded.changed).toBe(true);
		expect(decoded.unknownFields).not.toHaveProperty("openAIApiKey");
		expect(decoded.unknownFields).not.toHaveProperty("diarizationApiKey");
		expect(JSON.stringify(persisted)).not.toContain("must-not-survive");
		expect(persisted).not.toHaveProperty("openAIApiKey");
		expect(persisted).not.toHaveProperty("diarizationApiKey");
	});

	it("preserves provider-owned SecretStorage IDs and removes tampered v2 references", () => {
		const valid = decodePodNotesData({
			schemaVersion: 2,
			openAISecretId: "podnotes-openai-api-key-2",
		});
		const foreign = decodePodNotesData({
			schemaVersion: 2,
			openAISecretId: "shared-global-api-key",
			deepgramSecretId: "podnotes-openai-api-key",
		});

		expect(valid.settings.openAISecretId).toBe("podnotes-openai-api-key-2");
		expect(foreign.settings.openAISecretId).toBe("");
		expect(foreign.settings.deepgramSecretId).toBe("");
		expect(foreign.changed).toBe(true);
		expect(foreign.warnings).toContain(
			"openAISecretId: foreign or wrong-provider SecretStorage ID; reference was removed",
		);
		expect(foreign.warnings).toContain(
			"deepgramSecretId: foreign or wrong-provider SecretStorage ID; reference was removed",
		);
	});

	it("keeps every numbered SecretStorage ID that released versions accept", () => {
		const accepted = decodePodNotesData({
			schemaVersion: 2,
			openAISecretId: "podnotes-openai-api-key-1",
			deepgramSecretId: "podnotes-deepgram-api-key-10",
		});
		const rejected = decodePodNotesData({
			schemaVersion: 2,
			openAISecretId: "podnotes-openai-api-key-0",
			deepgramSecretId: "podnotes-deepgram-api-key-01",
		});

		expect(accepted.settings.openAISecretId).toBe("podnotes-openai-api-key-1");
		expect(accepted.settings.deepgramSecretId).toBe("podnotes-deepgram-api-key-10");
		expect(accepted.warnings).toEqual([]);
		expect(rejected.settings.openAISecretId).toBe("");
		expect(rejected.settings.deepgramSecretId).toBe("");
	});

	it("salvages valid fields and only drops individually invalid collection entries", () => {
		const validEpisode = {
			...episode("Valid"),
			episodeDate: episodeDate.toISOString(),
		};
		const decoded = decodePodNotesData({
			schemaVersion: 1,
			defaultVolume: 3,
			queue: {
				name: "Queue",
				icon: "list-ordered",
				shouldEpisodeRemoveAfterPlay: true,
				shouldRepeat: false,
				episodes: [validEpisode, { title: 42 }],
			},
			downloadedEpisodes: {
				Podcast: [
					{ ...validEpisode, filePath: "episode.mp3" },
					{ ...validEpisode, title: "No path" },
				],
			},
			playlists: { Valid: playlist("Valid", episode("Playlist")), Broken: null },
		});

		expect(decoded.settings.defaultVolume).toBe(1);
		expect(decoded.settings.queue.episodes.map((item) => item.title)).toEqual(["Valid"]);
		expect(decoded.settings.downloadedEpisodes.Podcast).toHaveLength(1);
		expect(decoded.settings.downloadedEpisodes.Podcast[0]).toMatchObject({
			filePath: "episode.mp3",
			size: 0,
		});
		expect(Object.keys(decoded.settings.playlists)).toEqual(["Valid"]);
		expect(decoded.warnings).toContain("defaultVolume: value was clamped");
		expect(decoded.warnings).toContain(
			"queue.episodes[1].title: expected a string; episode was skipped",
		);
	});

	it("removes an invalid date while preserving the episode", () => {
		const decoded = decodePodNotesData({
			currentEpisode: { ...episode("Restored"), episodeDate: "not-a-date" },
		});

		expect(decoded.settings.currentEpisode).toMatchObject({ title: "Restored" });
		expect(decoded.settings.currentEpisode?.episodeDate).toBeUndefined();
		expect(decoded.warnings).toContain("currentEpisode.episodeDate: invalid date was removed");
	});

	it("backfills fields missing from early episode and download snapshots", () => {
		const early = {
			title: "Early",
			streamUrl: "early.mp3",
			url: "",
			description: "",
			podcastName: "Old Podcast",
			filePath: "early.mp3",
		};
		const decoded = decodePodNotesData({
			currentEpisode: early,
			downloadedEpisodes: { "Old Podcast": [early] },
		});

		expect(decoded.settings.currentEpisode?.content).toBe("");
		expect(decoded.settings.downloadedEpisodes["Old Podcast"][0].size).toBe(0);
	});

	it("keeps an episode's guid in every persisted episode container through load and save", () => {
		const stored = JSON.parse(
			JSON.stringify(encodePodNotesData(settingsWithEveryEpisodeContainer())),
			(_key, value: unknown) =>
				isEpisodeRecord(value) ? { ...value, guid: `guid-${value.title}` } : value,
		) as Record<string, unknown>;

		const decoded = decodePodNotesData(stored);
		const { settings } = decoded;

		expect(decoded.warnings).toEqual([]);
		expect(
			[
				settings.currentEpisode,
				settings.queue.episodes[0],
				settings.favorites.episodes[0],
				settings.playlists.Custom.currentEpisode,
				settings.downloadedEpisodes["Test Podcast"][0],
			].map((saved) => saved?.guid),
		).toEqual([
			"guid-Current",
			"guid-Queued",
			"guid-Favorite",
			"guid-Custom",
			"guid-Downloaded",
		]);
		expect(
			JSON.parse(JSON.stringify(encodePodNotesData(settings, decoded.unknownFields))),
		).toEqual(stored);
	});

	it("keeps an episode's shared title mark only when it is true", () => {
		const decoded = decodePodNotesData({
			currentEpisode: { ...episode("Restored"), sharedTitle: "no" },
			queue: { episodes: [{ ...episode("Queued"), sharedTitle: true }] },
		});

		expect(decoded.settings.currentEpisode).not.toHaveProperty("sharedTitle");
		expect(decoded.settings.queue.episodes[0].sharedTitle).toBe(true);
		expect(decoded.warnings).toEqual(["currentEpisode.sharedTitle: expected true"]);
	});

	it("drops a guid that is not a string", () => {
		const decoded = decodePodNotesData({
			currentEpisode: { ...episode("Restored"), guid: 12345 },
		});

		expect(decoded.settings.currentEpisode).toMatchObject({ title: "Restored" });
		expect(decoded.settings.currentEpisode).not.toHaveProperty("guid");
		expect(decoded.warnings).toEqual(["currentEpisode.guid: expected a string"]);
	});

	it("loads a 2.21.1 library unchanged, and saves it with the headset defaults and no feed cache preference", () => {
		const decoded = decodePodNotesData(structuredClone(released2211));
		const { feedCache, ...rest } = released2211;

		expect(decoded.warnings).toEqual([]);
		expect(decoded.changed).toBe(false);
		expect(feedCache).toEqual({ enabled: true, ttlHours: 6 });
		expect(
			JSON.parse(JSON.stringify(encodePodNotesData(decoded.settings, decoded.unknownFields))),
		).toEqual({
			...rest,
			headsetPreviousTrack: "captureTimestamp",
			headsetNextTrack: "skipForward",
			libraryId: "",
			elevenLabsSecretId: "",
			openRouterSecretId: "",
			openAICompatibleSecretId: "",
			transcript: {
				...rest.transcript,
				provider: "elevenlabs",
				model: "",
				serverUrl: "",
				paragraphLength: "default",
			},
		});
	});

	describe("the transcription provider of a library saved by 2.24.0", () => {
		type Released = typeof released2240;
		const DEEPGRAM_KEY = "podnotes-deepgram-api-key";
		const OPENAI_KEY = "podnotes-openai-api-key";
		/** The 2.24.0 library after its settings tab set these fields. */
		const library = (
			diarization: Partial<Released["transcript"]["diarization"]>,
			keys: Partial<Pick<Released, "openAISecretId" | "deepgramSecretId">> = {},
		) => ({
			...structuredClone(released2240),
			...keys,
			transcript: {
				...released2240.transcript,
				diarization: { ...released2240.transcript.diarization, ...diarization },
			},
		});
		const saved = (data: unknown) => {
			const decoded = decodePodNotesData(data);
			return JSON.parse(
				JSON.stringify(encodePodNotesData(decoded.settings, decoded.unknownFields)),
			);
		};
		/** The root fields this version adds to a 2.24.0 library when it saves. */
		const ADDED = {
			elevenLabsSecretId: "",
			openRouterSecretId: "",
			openAICompatibleSecretId: "",
		};
		/** The library as saved, with the root fields and the server address this version adds. */
		const savedAs = (file: typeof released2240) => ({
			...file,
			...ADDED,
			transcript: { ...file.transcript, serverUrl: "", paragraphLength: "default" },
		});

		it.each([
			[
				"speaker labels with Deepgram and its key linked",
				library(
					{ enabled: true, provider: "deepgram" },
					{ deepgramSecretId: DEEPGRAM_KEY },
				),
				"deepgram",
			],
			[
				"speaker labels with Deepgram and no Deepgram key, beside an OpenAI key",
				library({ enabled: true, provider: "deepgram" }, { openAISecretId: OPENAI_KEY }),
				"deepgram",
			],
			[
				"speaker labels with Deepgram and no key at all",
				library({ enabled: true, provider: "deepgram" }),
				"deepgram",
			],
			[
				"speaker labels with OpenAI",
				library({ enabled: true, provider: "openai" }, { openAISecretId: OPENAI_KEY }),
				"openai",
			],
			[
				"speaker labels with OpenAI and no key",
				library({ enabled: true, provider: "openai" }),
				"openai",
			],
			[
				"no speaker labels and an OpenAI key linked",
				library({ enabled: false, provider: "openai" }, { openAISecretId: OPENAI_KEY }),
				"openai",
			],
			[
				"Deepgram picked while speaker labels are off, beside an OpenAI key",
				library(
					{ enabled: false, provider: "deepgram" },
					{ openAISecretId: OPENAI_KEY, deepgramSecretId: DEEPGRAM_KEY },
				),
				"openai",
			],
			["no speaker labels and no key", structuredClone(released2240), "elevenlabs"],
			[
				"Deepgram picked while speaker labels are off, with only its key",
				library(
					{ enabled: false, provider: "deepgram" },
					{ deepgramSecretId: DEEPGRAM_KEY },
				),
				"elevenlabs",
			],
		])(
			"%s gets its provider, on the recommended model, without a repair",
			(_state, data, provider) => {
				const decoded = decodePodNotesData(structuredClone(data));

				expect(decoded.settings.transcript.provider).toBe(provider);
				expect(decoded.settings.transcript.model).toBe("");
				expect(decoded.settings.transcript.diarization.enabled).toBe(
					data.transcript.diarization.enabled,
				);
				expect(decoded.warnings).toEqual([]);
				expect(decoded.changed).toBe(false);
			},
		);

		it.each([
			[
				"speaker labels with Deepgram",
				library(
					{ enabled: true, provider: "deepgram" },
					{ deepgramSecretId: DEEPGRAM_KEY },
				),
			],
			[
				"speaker labels with OpenAI",
				library({ enabled: true, provider: "openai" }, { openAISecretId: OPENAI_KEY }),
			],
			["no key", structuredClone(released2240)],
		])(
			"a save of a library with %s adds the provider, the model, an empty server address and empty ElevenLabs, OpenRouter and OpenAI-compatible server key references, and changes nothing else",
			(_state, data) => {
				const decoded = decodePodNotesData(structuredClone(data));
				const { provider, model } = decoded.settings.transcript;

				const file = saved(data);

				expect(file).toEqual({
					...data,
					...ADDED,
					transcript: {
						...data.transcript,
						provider,
						model,
						serverUrl: "",
						paragraphLength: "default",
					},
				});
				expect(JSON.stringify(file.transcript.diarization)).toBe(
					JSON.stringify(data.transcript.diarization),
				);
				expect(saved(file)).toEqual(file);
				expect(decodePodNotesData(file).changed).toBe(false);
			},
		);

		it("a provider chosen since stays, whatever the 2.24.0 fields say", () => {
			const data = library({ enabled: true, provider: "deepgram" });
			const file = {
				...data,
				transcript: { ...data.transcript, provider: "openai", model: "gpt-transcribe" },
			};

			const decoded = decodePodNotesData(structuredClone(file));

			expect(decoded.settings.transcript).toMatchObject({
				provider: "openai",
				model: "gpt-transcribe",
			});
			expect(saved(file)).toEqual(savedAs(file));
		});

		it("a provider and a model this version does not have are kept as stored, without a repair", () => {
			const file = {
				...structuredClone(released2240),
				transcript: {
					...released2240.transcript,
					provider: "assemblyai",
					model: "universal-3-6-pro",
				},
			};

			const decoded = decodePodNotesData(structuredClone(file));

			expect(decoded.settings.transcript).toMatchObject({
				provider: "assemblyai",
				model: "universal-3-6-pro",
			});
			expect(decoded.warnings).toEqual([]);
			expect(decoded.changed).toBe(false);
			expect(saved(file)).toEqual(savedAs(file));
		});

		it("a value 2.24.0 would have clamped in its provider field is left as found", () => {
			const file = library({ enabled: true, provider: "elevenlabs" });

			const decoded = decodePodNotesData(structuredClone(file));

			expect(decoded.warnings).toEqual([]);
			expect(saved(file).transcript.diarization).toEqual(file.transcript.diarization);
		});

		it("a library from before 2.19.0 that holds its OpenAI key as text stays on OpenAI", () => {
			const legacy = {
				schemaVersion: 1,
				transcript: { path: "t/{{title}}.md", template: "{{transcript}}" },
			};
			const providerOf = (data: unknown) =>
				decodePodNotesData(data).settings.transcript.provider;

			expect(providerOf({ ...legacy, openAIApiKey: "sk-legacy" })).toBe("openai");
			expect(providerOf(legacy)).toBe("elevenlabs");
		});

		it("a library saved before speaker labels existed keeps them off", () => {
			const { path, template } = released2240.transcript;

			const decoded = decodePodNotesData({
				...structuredClone(released2240),
				transcript: { path, template },
			});

			expect(decoded.settings.transcript.diarization).toEqual({
				enabled: false,
				speakerTemplate: "**{{speaker}}:** ",
			});
			expect(decoded.warnings).toEqual([]);
		});

		it("a new install starts on ElevenLabs with speaker labels on", () => {
			const { transcript, elevenLabsSecretId } = decodePodNotesData(undefined).settings;

			expect(transcript).toMatchObject({
				provider: "elevenlabs",
				model: "",
				paragraphLength: "default",
				diarization: { enabled: true },
			});
			expect(elevenLabsSecretId).toBe("");
		});

		it("reads transcript paragraphLength, defaults cleanly when omitted, and falls back with a warning on unrecognized values", () => {
			const omitted = decodePodNotesData(structuredClone(released2240));
			expect(omitted.settings.transcript.paragraphLength).toBe("default");
			expect(omitted.warnings).toEqual([]);
			expect(omitted.changed).toBe(false);

			for (const preset of ["default", "short", "sentences", "per-segment"] as const) {
				const decoded = decodePodNotesData({
					...structuredClone(released2240),
					transcript: { ...released2240.transcript, paragraphLength: preset },
				});
				expect(decoded.settings.transcript.paragraphLength).toBe(preset);
				expect(decoded.warnings).toEqual([]);
				expect(decoded.changed).toBe(false);
				expect(encodePodNotesData(decoded.settings).transcript.paragraphLength).toBe(
					preset,
				);
			}

			for (const invalid of ["compact", "", "toString", "__proto__", 12, null]) {
				const repaired = decodePodNotesData({
					...structuredClone(released2240),
					transcript: { ...released2240.transcript, paragraphLength: invalid },
				});
				expect(repaired.settings.transcript.paragraphLength).toBe("default");
				expect(repaired.warnings).toEqual(["transcript.paragraphLength: unknown value"]);
				expect(repaired.changed).toBe(true);
			}
		});
	});

	it("reads the headset mapping, and an action the button does not have as its default", () => {
		const decoded = decodePodNotesData({
			...structuredClone(released2211),
			headsetPreviousTrack: "previousChapter",
			headsetNextTrack: "nextInQueue",
		});
		expect(decoded.warnings).toEqual([]);
		expect([decoded.settings.headsetPreviousTrack, decoded.settings.headsetNextTrack]).toEqual([
			"previousChapter",
			"nextInQueue",
		]);

		for (const action of ["skipForward", "toString", "__proto__", 3]) {
			const repaired = decodePodNotesData({
				...structuredClone(released2211),
				headsetPreviousTrack: action,
			});
			expect(repaired.settings.headsetPreviousTrack).toBe("captureTimestamp");
			expect(repaired.warnings).toEqual(["headsetPreviousTrack: unknown value"]);
		}
	});

	it("reads a feed cache turned off as no setting at all, keeping the fields it does not know", () => {
		const decoded = decodePodNotesData({
			...structuredClone(released2211),
			feedCache: { enabled: false, ttlHours: 1 },
			futureField: { kept: true },
		});
		const encoded = JSON.parse(
			JSON.stringify(encodePodNotesData(decoded.settings, decoded.unknownFields)),
		);

		expect(decoded.warnings).toEqual([]);
		expect(decoded.changed).toBe(false);
		expect(decoded.unknownFields).toEqual({ futureField: { kept: true } });
		expect(encoded).not.toHaveProperty("feedCache");
		expect(encoded.futureField).toEqual({ kept: true });
		expect(decodeFeedCacheAs2211(encoded.feedCache)).toEqual({ enabled: true, ttlHours: 6 });
		expect(decodeFeedCacheAs2211(released2211.feedCache)).toEqual(released2211.feedCache);
		expect(decodeFeedCacheAs2211({ enabled: false, ttlHours: 1 })).toEqual({
			enabled: false,
			ttlHours: 1,
		});
	});

	it.each([
		["a 2.21.1 library's one-decimal default speed", 1.3],
		["the rate menu's quarter speed as the default", 1.25],
	])("loads and saves %s unchanged", (_case, rate) => {
		const decoded = decodePodNotesData({
			...structuredClone(released2211),
			defaultPlaybackRate: rate,
		});

		expect(decoded.warnings).toEqual([]);
		expect(decoded.changed).toBe(false);
		expect(decoded.settings.defaultPlaybackRate).toBe(rate);
		expect(encodePodNotesData(decoded.settings).defaultPlaybackRate).toBe(rate);
	});

	const storedDownload = (downloadedByPodNotes: unknown) => ({
		...episode("Downloaded"),
		episodeDate: episodeDate.toISOString(),
		filePath: "Podcasts/downloaded.mp3",
		size: 42,
		downloadedByPodNotes,
	});

	it("keeps a download PodNotes recorded as its own through load and save", () => {
		const decoded = decodePodNotesData({
			downloadedEpisodes: { "Test Podcast": [storedDownload(true)] },
		});
		const persisted = encodePodNotesData(decoded.settings, decoded.unknownFields);

		expect(decoded.warnings).toEqual([]);
		expect(decoded.settings.downloadedEpisodes["Test Podcast"][0]).toMatchObject({
			downloadedByPodNotes: true,
		});
		expect(persisted.downloadedEpisodes["Test Podcast"][0]).toMatchObject({
			downloadedByPodNotes: true,
		});
	});

	it.each([["true"], [1], [false]])("does not trust download ownership stored as %o", (value) => {
		const decoded = decodePodNotesData({
			downloadedEpisodes: { "Test Podcast": [storedDownload(value)] },
		});

		expect(decoded.settings.downloadedEpisodes["Test Podcast"][0]).not.toHaveProperty(
			"downloadedByPodNotes",
		);
		expect(decoded.warnings).toEqual([
			"downloadedEpisodes.Test Podcast[0].downloadedByPodNotes: value was normalized",
		]);
	});

	it("preserves safe unknown root and nested fields across a schema upgrade", () => {
		const decoded = decodePodNotesData({
			schemaVersion: 1,
			futureRootField: { enabled: true },
			queue: {
				...DEFAULT_SETTINGS.queue,
				futurePlaylistField: "kept",
			},
		});
		const persisted = encodePodNotesData(decoded.settings, decoded.unknownFields);

		expect(persisted.futureRootField).toEqual({ enabled: true });
		expect((persisted.queue as Record<string, unknown>).futurePlaylistField).toBe("kept");
	});

	it("removes a root __proto__ key and keeps a playlist named constructor", () => {
		const raw = JSON.parse(
			'{"schemaVersion":1,"__proto__":{"polluted":true},"playlists":{"constructor":{"episodes":[]}}}',
		) as Record<string, unknown>;
		const decoded = decodePodNotesData(raw);
		const persisted = encodePodNotesData(decoded.settings, decoded.unknownFields);

		expect(decoded.unknownFields).not.toHaveProperty("__proto__");
		expect(Object.keys(decoded.settings.playlists)).toEqual(["constructor"]);
		expect(Object.keys(JSON.parse(JSON.stringify(persisted)))).not.toContain("__proto__");
		expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
	});

	describe("entries named like Object.prototype members", () => {
		const names = ["toString", "__proto__", "constructor", "hasOwnProperty"];
		const maps = [
			"savedFeeds",
			"podNotes",
			"playedEpisodes",
			"playlists",
			"downloadedEpisodes",
		] as const;

		function library(entryNames: readonly string[]): unknown {
			const entries = (value: (name: string) => unknown) =>
				Object.fromEntries(entryNames.map((name) => [name, value(name)]));
			return JSON.parse(
				JSON.stringify({
					schemaVersion: PODNOTES_DATA_SCHEMA_VERSION,
					libraryId: "library",
					savedFeeds: entries((name) => ({
						title: name,
						url: `https://example.com/${name}.xml`,
						artworkUrl: "",
					})),
					podNotes: entries((name) => ({
						episodeName: "Ep",
						filePath: `Notes/${name}.md`,
						podcastFeedKey: name,
					})),
					playedEpisodes: entries((name) => ({
						title: "Ep",
						podcastName: name,
						time: 5,
						duration: 10,
						finished: false,
					})),
					playlists: entries((name) => ({
						name,
						icon: "list",
						episodes: [],
						shouldEpisodeRemoveAfterPlay: false,
						shouldRepeat: false,
					})),
					downloadedEpisodes: entries((name) => [
						{
							title: "Ep",
							podcastName: name,
							streamUrl: `https://example.com/${name}.mp3`,
							url: "",
							description: "",
							content: "",
							filePath: `${name}/Ep.mp3`,
							size: 1,
						},
					]),
				}),
			);
		}

		it("keeps every entry across a save and a reload", () => {
			const loaded = decodePodNotesData(library(names));
			const saved = JSON.stringify(encodePodNotesData(loaded.settings, loaded.unknownFields));
			const reloaded = decodePodNotesData(JSON.parse(saved));

			expect(loaded.warnings).toEqual([]);
			for (const map of maps) {
				expect(Object.keys(reloaded.settings[map]).sort()).toEqual([...names].sort());
			}
			expect(reloaded.settings.savedFeeds["__proto__"].url).toBe(
				"https://example.com/__proto__.xml",
			);
			const [download] = reloaded.settings.downloadedEpisodes[names[0]];
			expect(download.filePath).toBe(`${names[0]}/Ep.mp3`);
			expect(
				JSON.stringify(encodePodNotesData(reloaded.settings, reloaded.unknownFields)),
			).toBe(saved);
			expect(({} as { url?: string }).url).toBeUndefined();
		});

		it("finds nothing under a name the library does not have", () => {
			const { settings } = decodePodNotesData(library([]));

			for (const map of maps) {
				for (const name of [...names, "valueOf"]) {
					expect(settings[map][name], `${map}.${name}`).toBeUndefined();
				}
			}
		});
	});

	it.each([[[]], ["data"], [42], [true]])("fails closed for malformed root %o", (value) => {
		expect(() => decodePodNotesData(value)).toThrowError(PodNotesDataError);
	});

	it.each([0, -1, 1.5, "1", null])("fails closed for invalid schema version %o", (version) => {
		expect(() => decodePodNotesData({ schemaVersion: version })).toThrowError(
			/invalid schemaVersion/,
		);
	});

	it("fails closed for a future schema version", () => {
		expect(() => decodePodNotesData({ schemaVersion: 3 })).toThrowError(
			/schema v3 requires a newer version/,
		);
	});
});

/** An existing listener's data.json, apart from the timestamp setting under test. */
const listenerData = {
	savedFeeds: {
		"Test Podcast": {
			title: "Test Podcast",
			url: "https://example.com/feed.xml",
			artworkUrl: "https://example.com/artwork.jpg",
		},
	},
	podNotes: {},
	defaultPlaybackRate: 1.5,
	defaultVolume: 0.8,
	hidePlayedEpisodes: false,
	episodeListLimit: 10,
	playedEpisodes: {
		"Test Podcast::Episode 1": {
			title: "Episode 1",
			podcastName: "Test Podcast",
			time: 1830,
			duration: 3600,
			finished: false,
		},
	},
	favorites: {
		icon: "lucide-star",
		name: "Favorites",
		shouldEpisodeRemoveAfterPlay: false,
		shouldRepeat: false,
		episodes: [],
	},
	queue: {
		icon: "list-ordered",
		name: "Queue",
		shouldEpisodeRemoveAfterPlay: true,
		shouldRepeat: false,
		episodes: [],
	},
	autoQueue: true,
	playlists: {},
	skipBackwardLength: 15,
	skipForwardLength: 30,
	note: { path: "Podcasts/{{title}}.md", template: "# {{title}}\n\n{{description}}" },
	download: { path: "Podcasts/{{podcast}}/{{title}}" },
	downloadedEpisodes: {},
	localFiles: {
		icon: "folder",
		name: "Local Files",
		shouldEpisodeRemoveAfterPlay: false,
		shouldRepeat: false,
		episodes: [],
	},
};

describe("timestamp template (#345)", () => {
	it.each([null, undefined])("captures timestamps as links on a new install (%o)", (data) => {
		const decoded = decodePodNotesData(data);

		expect(decoded.settings.timestamp.template).toBe("- {{linktime}} ");
		expect(decoded.warnings).toEqual([]);
		expect(decoded.changed).toBe(true);
	});

	it.each(["- {{time}} ", "* {{time:mm:ss}} - "])(
		"keeps the saved template %o through load and save",
		(template) => {
			const decoded = decodePodNotesData({
				...listenerData,
				schemaVersion: 2,
				openAISecretId: "",
				deepgramSecretId: "",
				timestamp: { template, offset: 0 },
			});
			const persisted = encodePodNotesData(decoded.settings, decoded.unknownFields);

			expect(decoded.warnings).toEqual([]);
			expect(decoded.changed).toBe(false);
			expect(decoded.settings.timestamp).toEqual({ template, offset: 0 });
			expect(persisted.timestamp).toEqual({ template, offset: 0 });
		},
	);

	it.each([
		["no timestamp setting", listenerData, 0, []],
		["only a timestamp offset", { ...listenerData, timestamp: { offset: 5 } }, 5, []],
		[
			"a non-string template",
			{ ...listenerData, timestamp: { template: 42, offset: 0 } },
			0,
			["timestamp.template: expected a string"],
		],
	])("keeps plain timestamps for older data with %s", (_case, data, offset, warnings) => {
		const decoded = decodePodNotesData(data);

		expect(decoded.sourceVersion).toBe(0);
		expect(decoded.settings.timestamp).toEqual({ template: "- {{time}} ", offset });
		expect(decoded.warnings).toEqual(warnings);
	});
});

describe("QuickAdd choice", () => {
	const saved = (timestamp: Record<string, unknown>) =>
		decodePodNotesData({
			...listenerData,
			schemaVersion: 2,
			openAISecretId: "",
			deepgramSecretId: "",
			timestamp,
		});
	const persisted = ({ settings, unknownFields }: ReturnType<typeof decodePodNotesData>) =>
		JSON.stringify(encodePodNotesData(settings, unknownFields).timestamp);

	it("keeps the choice's id through load and save", () => {
		const decoded = saved({ template: "- {{time}} ", offset: 0, quickAddChoiceId: "log" });

		expect(decoded.warnings).toEqual([]);
		expect(decoded.changed).toBe(false);
		expect(decoded.settings.timestamp.quickAddChoiceId).toBe("log");
		expect(persisted(decoded)).toBe(
			'{"template":"- {{time}} ","offset":0,"quickAddChoiceId":"log"}',
		);
	});

	it("writes no choice for data without one", () => {
		const decoded = saved({ template: "- {{time}} ", offset: 0 });

		expect(persisted(decoded)).toBe('{"template":"- {{time}} ","offset":0}');
		expect(persisted(decodePodNotesData(null))).toBe(
			'{"template":"- {{linktime}} ","offset":0}',
		);
	});

	it("drops a choice id that is not text, with a warning", () => {
		const decoded = saved({ template: "- {{time}} ", offset: 0, quickAddChoiceId: 42 });

		expect(decoded.warnings).toEqual(["timestamp.quickAddChoiceId: expected a string"]);
		expect(persisted(decoded)).toBe('{"template":"- {{time}} ","offset":0}');
	});

	// 2.22.0 knows no quickAddChoiceId, and decodes the timestamp setting as this version
	// decodes a field it does not know, so a 2.22.0 device keeps the id when it saves.
	it("keeps a timestamp field this version does not know through load and save", () => {
		const decoded = saved({ template: "- {{time}} ", offset: 0, nextField: "kept" });

		expect(decoded.warnings).toEqual([]);
		expect(persisted(decoded)).toBe('{"template":"- {{time}} ","offset":0,"nextField":"kept"}');
	});
});
