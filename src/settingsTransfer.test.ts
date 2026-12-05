import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "./constants";
import {
	VAULT_LOCAL_KEYS,
	SETTINGS_EXPORT_TYPE,
	SETTINGS_EXPORT_VERSION,
	describeSecrets,
	mergeImportedSettings,
	parseImport,
	serializeSettings,
} from "./settingsTransfer";
import { decodePodNotesData } from "./persistence/podNotesData";
import type { IPodNotesSettings } from "./types/IPodNotesSettings";
import released2240 from "../tests/fixtures/persistence/released-2.24.0.json";
import released2240Export from "../tests/fixtures/persistence/released-2.24.0-export.json";

function makeSettings(overrides: Partial<IPodNotesSettings> = {}): IPodNotesSettings {
	return structuredClone({ ...DEFAULT_SETTINGS, ...overrides });
}

const NOW = "2026-06-14T00:00:00.000Z";

describe("private feed reference transfer", () => {
	it("redacts entity-escaped descriptions at export without changing public bytes", () => {
		const address = "https://private.example.com/rss?auth=EXPORT_ENTITY_SENTINEL";
		const publicText = "Public https&#58;&#x2F;&#x2F;private.example.com/public?a=1&amp;b=2";
		const settings = makeSettings({
			savedFeeds: {
				Paid: {
					title: "Paid",
					url: "podnotes-private-feed:Paid",
					artworkUrl: "",
					description: `${address.replace(":", "&#58;").replaceAll("/", "&#x2F;")}. ${publicText}`,
				},
				Public: {
					title: "Public",
					url: "https://public.example/rss",
					artworkUrl: "",
					description: publicText,
				},
			},
		});
		const { settings: exported } = serializeSettings(
			settings,
			{},
			"2.21.1",
			NOW,
			new Map([[address, "podnotes-private-feed:Paid"]]),
		);
		expect(exported.savedFeeds?.Public).toEqual(settings.savedFeeds.Public);
		expect(exported.savedFeeds?.Paid.description).toBe(
			`podnotes-private-feed:Paid. ${publicText}`,
		);
	});

	it("puts no private feed address in a settings export, including quoted episode text", () => {
		const address = "https://private.example/feed?auth=EXPORT_SENTINEL";
		const placeholder = "podnotes-private-feed:Private";
		const settings = makeSettings({
			savedFeeds: {
				Private: {
					title: "Private",
					url: placeholder,
					artworkUrl: "",
					urlSecretId: "podnotes-feed-url-12345678-9abc-4def-8123-456789abcdef",
				},
			},
			favorites: {
				...DEFAULT_SETTINGS.favorites,
				episodes: [
					{
						title: "Private episode",
						podcastName: "Private",
						feedUrl: placeholder,
						streamUrl: "https://media.example/audio.mp3?sig=KEEP_MEDIA",
						url: "https://example.com/episode",
						content: "",
						description: `Your feed: ${address}`,
					},
				],
			},
		});
		const envelope = serializeSettings(
			settings,
			{},
			"2.21.1",
			NOW,
			new Map([[address, placeholder]]),
		);
		expect(JSON.stringify(envelope)).not.toContain("EXPORT_SENTINEL");
		expect(envelope.settings.favorites?.episodes[0]).toMatchObject({
			description: `Your feed: ${placeholder}`,
			streamUrl: "https://media.example/audio.mp3?sig=KEEP_MEDIA",
		});
		expect(settings.favorites.episodes[0].description).toContain("EXPORT_SENTINEL");
	});
	it("drops a foreign secret reference instead of transferring it as a feed identity", () => {
		const result = parseImport(
			JSON.stringify({
				savedFeeds: {
					Private: {
						title: "Private",
						url: "podnotes-private-feed:Private",
						artworkUrl: "",
						urlSecretId: "podnotes-openai-api-key",
					},
				},
			}),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error(result.error);
		expect(result.settings.savedFeeds?.Private.urlSecretId).toBeUndefined();
	});

	it("keeps the existing private feed ID and placeholder in settings exports", async () => {
		const { serializeSettings } = await import("./settingsTransfer");
		const { DEFAULT_SETTINGS } = await import("./constants");
		const settings = {
			...structuredClone(DEFAULT_SETTINGS),
			savedFeeds: {
				Private: {
					title: "Private",
					url: "podnotes-private-feed:Private",
					urlSecretId: "podnotes-feed-url-12345678-9abc-4def-8123-456789abcdef",
					artworkUrl: "",
				},
			},
		};
		const envelope = serializeSettings(
			settings,
			{},
			"0.0.0",
			"2026-07-11T00:00:00Z",
			new Map(),
		);
		const exported = (
			envelope.settings as unknown as Record<string, Record<string, Record<string, unknown>>>
		).savedFeeds.Private;
		expect(exported.urlSecretId).toBe(settings.savedFeeds.Private.urlSecretId);
		expect(exported.url).toBe("podnotes-private-feed:Private");
	});

	it("keeps an imported private feed ID for setup on this device", async () => {
		const { parseImport } = await import("./settingsTransfer");
		const result = parseImport(
			JSON.stringify({
				savedFeeds: {
					Foreign: {
						title: "Foreign",
						url: "podnotes-private-feed:Foreign",
						urlSecretId: "podnotes-feed-url-12345678-9abc-4def-8123-456789abcdef",
						artworkUrl: "",
					},
				},
			}),
		);
		expect(result.ok).toBe(true);
		if (result.ok) {
			const feed = (
				result.settings.savedFeeds as unknown as Record<string, Record<string, unknown>>
			).Foreign;
			expect(feed.urlSecretId).toBe("podnotes-feed-url-12345678-9abc-4def-8123-456789abcdef");
			expect(feed.url).toBe("podnotes-private-feed:Foreign");
		}
	});
});

describe("serializeSettings", () => {
	it("wraps settings in a versioned envelope", () => {
		const envelope = serializeSettings(makeSettings(), {}, "2.16.0", NOW, new Map());

		expect(envelope.type).toBe(SETTINGS_EXPORT_TYPE);
		expect(envelope.version).toBe(SETTINGS_EXPORT_VERSION);
		expect(envelope.pluginVersion).toBe("2.16.0");
		expect(envelope.exportedAt).toBe(NOW);
	});

	it("excludes runtime/vault-specific state even when populated", () => {
		const settings = makeSettings({
			playedEpisodes: {
				ep: { title: "ep", podcastName: "p", time: 1, duration: 2, finished: false },
			},
			podNotes: { ep: { title: "ep", podcastName: "p" } as never },
			downloadedEpisodes: { p: [] },
			currentEpisode: { title: "ep" } as never,
		});

		const { settings: exported } = serializeSettings(settings, {}, "2.16.0", NOW, new Map());

		for (const key of VAULT_LOCAL_KEYS) {
			expect(exported).not.toHaveProperty(key as string);
		}
	});

	it("keeps SecretStorage references out and puts opted-in values in a separate payload", () => {
		const settings = makeSettings({ openAISecretId: "podnotes-openai-api-key" });

		const ordinary = serializeSettings(settings, {}, "2.16.0", NOW, new Map());
		expect(ordinary.settings).not.toHaveProperty("openAISecretId");
		expect(ordinary).not.toHaveProperty("secrets");

		const withKey = serializeSettings(
			settings,
			{ secrets: { openAI: "sk-secret" } },
			"2.16.0",
			NOW,
			new Map(),
		);
		expect(withKey.settings).not.toHaveProperty("openAISecretId");
		expect(withKey.secrets).toEqual({ openAI: "sk-secret" });
	});

	it("keeps every provider's value in the explicit top-level payload (#168)", () => {
		const settings = makeSettings({
			openAISecretId: "podnotes-openai-api-key",
			deepgramSecretId: "podnotes-deepgram-api-key",
			elevenLabsSecretId: "podnotes-elevenlabs-api-key",
			openRouterSecretId: "podnotes-openrouter-api-key",
			openAICompatibleSecretId: "podnotes-openai-compatible-api-key",
		});
		const secrets = {
			openAI: "sk-secret",
			deepgram: "dg-secret",
			elevenLabs: "el-secret",
			openRouter: "or-secret",
			openAICompatible: "server-secret",
		};

		const without = serializeSettings(settings, {}, "2.16.0", NOW, new Map());
		expect(without.settings).not.toHaveProperty("openAISecretId");
		expect(without.settings).not.toHaveProperty("deepgramSecretId");
		expect(without.settings).not.toHaveProperty("elevenLabsSecretId");
		expect(without.settings).not.toHaveProperty("openRouterSecretId");
		expect(without.settings).not.toHaveProperty("openAICompatibleSecretId");

		const withKeys = serializeSettings(settings, { secrets }, "2.16.0", NOW, new Map());
		expect(withKeys.version).toBe(2);
		expect(withKeys.secrets).toEqual(secrets);
		expect(JSON.stringify(withKeys.settings)).not.toContain("secret");
	});

	it("never lets the Deepgram key ride along inside the transcript object (#168)", () => {
		// The key lives top-level precisely so it can be redacted; the nested
		// transcript object (copied wholesale) must never carry a secret.
		const settings = makeSettings({ deepgramSecretId: "podnotes-deepgram-api-key" });
		const { settings: exported } = serializeSettings(settings, {}, "2.16.0", NOW, new Map());
		expect(JSON.stringify(exported.transcript ?? {})).not.toContain("dg-secret");
	});

	it("includes preferences, templates, and library", () => {
		const settings = makeSettings({
			note: { path: "notes/{{title}}.md", template: "# {{title}}" },
			savedFeeds: {
				Show: { title: "Show", url: "https://example.com/feed", artworkUrl: "" },
			},
		});

		const { settings: exported } = serializeSettings(settings, {}, "2.16.0", NOW, new Map());

		expect(exported.note).toEqual(settings.note);
		expect(exported.savedFeeds).toEqual(settings.savedFeeds);
		expect(exported.timestamp).toEqual(settings.timestamp);
	});

	it("leaves this vault's files behind but keeps the rest of the library", () => {
		const episode = (podcastName: string, title: string, streamUrl: string) => ({
			title,
			streamUrl,
			url: "",
			description: "",
			content: "",
			podcastName,
		});
		const memo = {
			...episode("local file", "Memo", "app://local/vault/Audio/Memo.mp3"),
			filePath: "Audio/Memo.mp3",
		};
		const show = episode("Show", "Ep 1", "https://media.example/ep1.mp3");
		const settings = makeSettings({
			localFiles: { ...DEFAULT_SETTINGS.localFiles, episodes: [memo] },
			queue: { ...DEFAULT_SETTINGS.queue, episodes: [memo, show] },
			favorites: { ...DEFAULT_SETTINGS.favorites, episodes: [memo] },
			playlists: { Mix: { ...DEFAULT_SETTINGS.queue, name: "Mix", episodes: [show, memo] } },
		});

		const { settings: exported } = serializeSettings(settings, {}, "2.16.0", NOW, new Map());

		expect(exported).not.toHaveProperty("localFiles");
		expect(JSON.stringify(exported)).not.toContain("Memo");
		expect(exported.queue?.episodes.map(({ title }) => title)).toEqual(["Ep 1"]);
		expect(exported.favorites?.episodes).toEqual([]);
		expect(exported.playlists?.Mix.episodes.map(({ title }) => title)).toEqual(["Ep 1"]);
	});

	it("carries no vault path in a playlist's current episode or in progress records", () => {
		const memo = {
			title: "Memo",
			streamUrl: "app://local/vault/Audio/Memo.mp3",
			url: "[[Audio/Memo.mp3]]",
			description: "",
			content: "",
			podcastName: "local file",
			filePath: "Audio/Memo.mp3",
		};
		const progress = {
			title: "Memo",
			podcastName: "local file",
			time: 3,
			duration: 9,
			finished: false,
		};
		const settings = makeSettings({
			queue: { ...DEFAULT_SETTINGS.queue, currentEpisode: memo },
			favorites: { ...DEFAULT_SETTINGS.favorites, currentEpisode: memo },
			playlists: { Mix: { ...DEFAULT_SETTINGS.queue, name: "Mix", currentEpisode: memo } },
			playedEpisodes: { "local file::Memo": { ...progress, ...memo } as never },
		});

		const { settings: exported } = serializeSettings(settings, {}, "2.16.0", NOW, new Map());
		const imported = parseImport(JSON.stringify(settings));

		for (const transferred of [exported, imported.ok ? imported.settings : {}]) {
			expect(JSON.stringify(transferred)).not.toContain("Audio/Memo.mp3");
			expect(transferred.playedEpisodes).toEqual({ "local file::Memo": progress });
		}
	});

	it("carries playback progress", () => {
		const progress = {
			title: "Ep 1",
			podcastName: "Show",
			time: 30,
			duration: 60,
			finished: false,
		};
		const settings = makeSettings({ playedEpisodes: { "Show::Ep 1": progress } });

		const { settings: exported } = serializeSettings(settings, {}, "2.16.0", NOW, new Map());

		expect(exported.playedEpisodes).toEqual({ "Show::Ep 1": progress });
	});

	it("encodes dates inside exported playlists as canonical text", () => {
		const date = new Date("2024-03-01T10:05:03.000Z");
		const settings = makeSettings({
			queue: {
				...DEFAULT_SETTINGS.queue,
				episodes: [
					{
						title: "Queued",
						streamUrl: "queued.mp3",
						url: "",
						description: "",
						content: "",
						podcastName: "Podcast",
						episodeDate: date,
					},
				],
			},
		});

		const exported = serializeSettings(settings, {}, "2.17.3", NOW, new Map());
		expect(exported.settings.queue?.episodes[0].episodeDate).toBe(date.toISOString());
	});
});

describe("parseImport", () => {
	it("rejects invalid JSON", () => {
		const result = parseImport("not json {");
		expect(result.ok).toBe(false);
	});

	it("rejects a non-object payload", () => {
		expect(parseImport("[]").ok).toBe(false);
		expect(parseImport("42").ok).toBe(false);
		expect(parseImport("null").ok).toBe(false);
	});

	it("rejects an envelope from a newer format version", () => {
		const result = parseImport(
			JSON.stringify({
				type: SETTINGS_EXPORT_TYPE,
				version: SETTINGS_EXPORT_VERSION + 1,
				settings: { defaultVolume: 0.5 },
			}),
		);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toContain("newer version");
	});

	it("rejects a non-integer or invalid version", () => {
		for (const version of [0, -1, 1.5]) {
			const result = parseImport(
				JSON.stringify({
					type: SETTINGS_EXPORT_TYPE,
					version,
					settings: { defaultVolume: 0.5 },
				}),
			);
			expect(result.ok).toBe(false);
		}
	});

	it("round-trips an exported envelope", () => {
		const settings = makeSettings({
			defaultPlaybackRate: 1.5,
			note: { path: "p", template: "t" },
		});
		const envelope = serializeSettings(settings, {}, "2.16.0", NOW, new Map());

		const result = parseImport(JSON.stringify(envelope));
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.meta.fromEnvelope).toBe(true);
			expect(result.settings.defaultPlaybackRate).toBe(1.5);
			expect(result.settings.note).toEqual({ path: "p", template: "t" });
		}
	});

	it("accepts a raw settings object and drops excluded runtime keys", () => {
		const raw = makeSettings({
			defaultVolume: 0.3,
			playedEpisodes: {
				ep: { title: "ep", podcastName: "p", time: 1, duration: 2, finished: true },
			},
			currentEpisode: { title: "ep" } as never,
		});

		const result = parseImport(JSON.stringify(raw));
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.meta.fromEnvelope).toBe(false);
			expect(result.settings.defaultVolume).toBe(0.3);
			for (const key of VAULT_LOCAL_KEYS) {
				expect(result.settings).not.toHaveProperty(key as string);
			}
		}
	});

	it("carries the headset mapping, and imports an action a button does not have as its default", () => {
		const settings = makeSettings({
			headsetPreviousTrack: "previousChapter",
			headsetNextTrack: "nextChapter",
		});
		const exported = serializeSettings(settings, {}, "3.0.0", NOW, new Map());
		const result = parseImport(
			JSON.stringify({
				...exported,
				settings: { ...exported.settings, headsetNextTrack: "previousChapter" },
			}),
		);
		expect(exported.settings).toMatchObject({
			headsetPreviousTrack: "previousChapter",
			headsetNextTrack: "nextChapter",
		});
		if (!result.ok) throw new Error(result.error);
		const merged = mergeImportedSettings(makeSettings(), result.settings);
		expect([merged.headsetPreviousTrack, merged.headsetNextTrack]).toEqual([
			"previousChapter",
			"skipForward",
		]);
	});

	it("drops an older export's feed cache preference, even caching off, and keeps the rest", () => {
		const result = parseImport(
			JSON.stringify({
				type: SETTINGS_EXPORT_TYPE,
				version: 2,
				settings: { defaultVolume: 0.5, feedCache: { enabled: false, ttlHours: 1 } },
			}),
		);
		expect(result).toMatchObject({ ok: true, settings: { defaultVolume: 0.5 } });
		if (!result.ok) return;
		expect(result.settings).not.toHaveProperty("feedCache");
		const merged = mergeImportedSettings(makeSettings(), result.settings);
		expect(merged).not.toHaveProperty("feedCache");
		expect(serializeSettings(merged, {}, "3.0.0", NOW, new Map()).settings).not.toHaveProperty(
			"feedCache",
		);
	});

	it("drops unknown keys", () => {
		const result = parseImport(JSON.stringify({ defaultVolume: 0.5, somethingElse: true }));
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.settings).not.toHaveProperty("somethingElse");
	});

	it("fails when no recognizable settings remain", () => {
		const result = parseImport(JSON.stringify({ somethingElse: true }));
		expect(result.ok).toBe(false);
	});

	it("rejects a raw data file from a newer persistence schema", () => {
		const result = parseImport(JSON.stringify({ schemaVersion: 3, defaultVolume: 0.5 }));
		expect(result).toEqual(
			expect.objectContaining({ ok: false, error: expect.stringContaining("schema v3") }),
		);
	});

	it("drops a wrong-typed top-level value", () => {
		const result = parseImport(
			JSON.stringify({ defaultVolume: "evil", note: { path: "p", template: "t" } }),
		);
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.settings).not.toHaveProperty("defaultVolume");
			expect(result.settings.note).toEqual({ path: "p", template: "t" });
		}
	});

	it("drops a wrong-typed nested field but keeps valid siblings", () => {
		const result = parseImport(JSON.stringify({ note: { path: 5, template: "keep" } }));
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.settings.note).toEqual({ template: "keep" });
		}
	});

	it("imports an exported QuickAdd choice into a vault with none", () => {
		const settings = makeSettings();
		settings.timestamp.quickAddChoiceId = "podnotes-capture";
		const result = parseImport(
			JSON.stringify(serializeSettings(settings, {}, "3.0.0", NOW, new Map())),
		);
		if (!result.ok) throw new Error(result.error);
		expect(
			mergeImportedSettings(makeSettings(), result.settings).timestamp.quickAddChoiceId,
		).toBe("podnotes-capture");
	});

	it("drops a QuickAdd choice id that is not a string", () => {
		const result = parseImport(
			JSON.stringify({ timestamp: { template: "keep", quickAddChoiceId: 42 } }),
		);
		if (!result.ok) throw new Error(result.error);
		expect(result.settings.timestamp).toEqual({ template: "keep" });
	});

	it("drops a timestamp field PodNotes does not know", () => {
		const result = parseImport(
			JSON.stringify({ timestamp: { template: "keep", choiceName: "Log timestamp" } }),
		);
		if (!result.ok) throw new Error(result.error);
		expect(result.settings.timestamp).toEqual({ template: "keep" });
	});

	it("rejects a typed envelope without a numeric version", () => {
		const result = parseImport(
			JSON.stringify({
				type: SETTINGS_EXPORT_TYPE,
				settings: { defaultVolume: 0.5 },
			}),
		);
		expect(result.ok).toBe(false);
	});

	it("does not pollute Object.prototype via __proto__", () => {
		const result = parseImport('{"defaultVolume": 0.5, "__proto__": {"polluted": true}}');
		expect(result.ok).toBe(true);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});

	it("does not pollute via a malicious envelope payload", () => {
		const result = parseImport(
			`{"type":"${SETTINGS_EXPORT_TYPE}","version":1,"settings":{"constructor":{"x":1},"defaultVolume":0.5}}`,
		);
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.settings).not.toHaveProperty("constructor");
		expect(({} as Record<string, unknown>).x).toBeUndefined();
	});

	it("reports whether the import includes the API key", () => {
		const withKey = parseImport(JSON.stringify({ openAIApiKey: "sk-x" }));
		expect(withKey.ok).toBe(true);
		if (withKey.ok) expect(withKey.meta.includesSecret).toBe(true);

		const withoutKey = parseImport(JSON.stringify({ defaultVolume: 0.5 }));
		expect(withoutKey.ok).toBe(true);
		if (withoutKey.ok) expect(withoutKey.meta.includesSecret).toBe(false);
	});

	it("drops an empty/whitespace secret so it cannot clobber a saved key (IE-05)", () => {
		const result = parseImport(
			JSON.stringify({
				defaultVolume: 0.5,
				openAIApiKey: "",
				diarizationApiKey: "   ",
			}),
		);

		expect(result.ok).toBe(true);
		if (result.ok) {
			// An empty secret is treated as absent: not carried into the merge, and
			// not counted as "includes a secret".
			expect(result.settings).not.toHaveProperty("openAIApiKey");
			expect(result.settings).not.toHaveProperty("diarizationApiKey");
			expect(result.meta.includesSecret).toBe(false);
		}
	});

	it("keeps a non-empty imported secret (IE-05)", () => {
		const result = parseImport(JSON.stringify({ openAIApiKey: "sk-real" }));
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.settings).not.toHaveProperty("openAIApiKey");
			expect(result.secrets.openAI).toBe("sk-real");
			expect(result.meta.includesSecret).toBe(true);
		}
	});

	it("parses the v2 secrets payload separately from settings", () => {
		const result = parseImport(
			JSON.stringify({
				type: SETTINGS_EXPORT_TYPE,
				version: 2,
				settings: { defaultVolume: 0.5, openAISecretId: "not-transferable" },
				secrets: {
					openAI: " sk ",
					deepgram: "dg",
					elevenLabs: "el",
					openRouter: "or",
					openAICompatible: "server",
				},
			}),
		);

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.settings).not.toHaveProperty("openAISecretId");
			expect(result.secrets).toEqual({
				openAI: "sk",
				deepgram: "dg",
				elevenLabs: "el",
				openRouter: "or",
				openAICompatible: "server",
			});
		}
	});

	it("rejects a malformed v2 secrets payload", () => {
		const result = parseImport(
			JSON.stringify({
				type: SETTINGS_EXPORT_TYPE,
				version: 2,
				settings: { defaultVolume: 0.5 },
				secrets: { openAI: 42 },
			}),
		);
		expect(result).toEqual(expect.objectContaining({ ok: false }));
	});

	it("extracts legacy values from v1 envelopes but not from v2 data", () => {
		const legacy = parseImport(
			JSON.stringify({
				type: SETTINGS_EXPORT_TYPE,
				version: 1,
				settings: { openAIApiKey: "sk-legacy" },
			}),
		);
		expect(legacy).toEqual(
			expect.objectContaining({ ok: true, secrets: { openAI: "sk-legacy" } }),
		);

		const retiredInV2 = parseImport(
			JSON.stringify({
				schemaVersion: 2,
				defaultVolume: 0.5,
				openAIApiKey: "must-not-return",
			}),
		);
		expect(retiredInV2).toEqual(expect.objectContaining({ ok: true, secrets: {} }));
	});

	it("drops a built-in playlist whose episodes is not an array (PL-10)", () => {
		const result = parseImport(
			JSON.stringify({
				defaultVolume: 0.5,
				favorites: { name: "Favorites", icon: "star", episodes: "boom" },
				localFiles: { name: "Local Files", icon: "folder" },
			}),
		);

		expect(result.ok).toBe(true);
		if (result.ok) {
			// Malformed built-ins are dropped so the merge falls back to the default
			// (which carries episodes: []), instead of feeding the UI a bad shape.
			expect(result.settings).not.toHaveProperty("favorites");
			expect(result.settings).not.toHaveProperty("localFiles");
		}
	});

	it("keeps a well-formed built-in playlist (PL-10)", () => {
		const favorites = {
			name: "Favorites",
			icon: "star",
			shouldEpisodeRemoveAfterPlay: false,
			shouldRepeat: false,
			episodes: [],
		};
		const result = parseImport(JSON.stringify({ favorites }));

		expect(result.ok).toBe(true);
		if (result.ok) expect(result.settings.favorites).toEqual(favorites);
	});

	it("drops only the malformed entries from the playlists map (PL-10)", () => {
		const good = {
			name: "Good",
			icon: "list",
			shouldEpisodeRemoveAfterPlay: false,
			shouldRepeat: false,
			episodes: [],
		};
		const result = parseImport(
			JSON.stringify({
				playlists: {
					Good: good,
					NoEpisodes: { name: "NoEpisodes", icon: "list" },
					BadEpisodes: { name: "BadEpisodes", episodes: 42 },
					NotAnObject: "nope",
				},
			}),
		);

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(Object.keys(result.settings.playlists ?? {})).toEqual(["Good"]);
			expect(result.settings.playlists?.Good).toEqual(good);
		}
	});
});

describe("mergeImportedSettings", () => {
	it("overrides preferences while preserving this vault's progress", () => {
		const current = makeSettings({
			defaultVolume: 1,
			playedEpisodes: {
				ep: { title: "ep", podcastName: "p", time: 5, duration: 9, finished: false },
			},
		});

		const merged = mergeImportedSettings(current, { defaultVolume: 0.25 });

		expect(merged.defaultVolume).toBe(0.25);
		expect(merged.playedEpisodes).toEqual(current.playedEpisodes);
	});

	it("adds imported progress without overwriting this vault's", () => {
		const played = (title: string, time: number) => ({
			title,
			podcastName: "Show",
			time,
			duration: 60,
			finished: false,
		});
		const current = makeSettings({ playedEpisodes: { "Show::Ep 1": played("Ep 1", 10) } });

		const merged = mergeImportedSettings(current, {
			playedEpisodes: {
				"Show::Ep 1": played("Ep 1", 50),
				"Show::Ep 2": played("Ep 2", 20),
			},
		});

		expect(merged.playedEpisodes).toEqual({
			"Show::Ep 1": played("Ep 1", 10),
			"Show::Ep 2": played("Ep 2", 20),
		});
	});

	it("backfills partial nested objects from defaults so no field is blanked", () => {
		const current = makeSettings();
		// A hand-edited file that only sets timestamp.offset.
		const merged = mergeImportedSettings(current, {
			timestamp: { offset: 7 } as never,
		});

		expect(merged.timestamp.offset).toBe(7);
		expect(merged.timestamp.template).toBe(DEFAULT_SETTINGS.timestamp.template);
	});

	it("revives imported playlist dates before hydrating live stores", () => {
		const date = "2024-03-01T10:05:03.000Z";
		const current = makeSettings();
		const merged = mergeImportedSettings(current, {
			queue: {
				...DEFAULT_SETTINGS.queue,
				episodes: [
					{
						title: "Queued",
						streamUrl: "queued.mp3",
						url: "",
						description: "",
						content: "",
						podcastName: "Podcast",
						episodeDate: date as unknown as Date,
					},
				],
			},
		});

		expect(merged.queue.episodes[0].episodeDate).toEqual(new Date(date));
	});

	it("replaces collection settings wholesale rather than merging them", () => {
		const current = makeSettings({
			savedFeeds: {
				B: { title: "B", url: "https://b.example/feed", artworkUrl: "" },
			},
		});

		const merged = mergeImportedSettings(current, {
			savedFeeds: {
				A: { title: "A", url: "https://a.example/feed", artworkUrl: "" },
			},
		});

		expect(Object.keys(merged.savedFeeds)).toEqual(["A"]);
	});

	it("preserves a saved secret when the import omits it (IE-05)", () => {
		const current = makeSettings({
			openAISecretId: "podnotes-openai-api-key-2",
			deepgramSecretId: "podnotes-deepgram-api-key-2",
		});

		// parseImport strips empty secrets, so a raw data.json with blank keys
		// arrives here without them; the merge must keep the configured keys.
		const merged = mergeImportedSettings(current, { defaultVolume: 0.5 });

		expect(merged.openAISecretId).toBe("podnotes-openai-api-key-2");
		expect(merged.deepgramSecretId).toBe("podnotes-deepgram-api-key-2");
	});

	it("keeps the current nested value when the import omits the field", () => {
		const current = makeSettings({
			note: { path: "custom/{{title}}.md", template: "custom" },
		});

		const merged = mergeImportedSettings(current, { defaultVolume: 0.5 });

		expect(merged.note).toEqual({ path: "custom/{{title}}.md", template: "custom" });
	});

	it("backfills a partial feedNote import (path-only) from defaults", () => {
		const current = makeSettings();

		const merged = mergeImportedSettings(current, {
			feedNote: { path: "MyPods/{{podcast}}.md" } as never,
		});

		expect(merged.feedNote.path).toBe("MyPods/{{podcast}}.md");
		expect(merged.feedNote.template).toBe(DEFAULT_SETTINGS.feedNote.template);
	});

	it("keeps the speaker settings an import leaves out", () => {
		const current = makeSettings();
		current.transcript.diarization.speakerTemplate = "{{speaker}} said: ";

		const merged = mergeImportedSettings(current, {
			transcript: {
				path: "t/{{title}}.md",
				template: "{{transcript}}",
				diarization: { enabled: true },
			} as never,
		});

		expect(merged.transcript.diarization).toEqual({
			enabled: true,
			speakerTemplate: "{{speaker}} said: ",
		});
	});
});

describe("the transcription provider in a settings file", () => {
	/** Settings as loaded from a 2.24.0 library that labels speakers with Deepgram. */
	const releasedDeepgramLibrary = () =>
		decodePodNotesData({
			...structuredClone(released2240),
			deepgramSecretId: "podnotes-deepgram-api-key",
			transcript: {
				...released2240.transcript,
				diarization: {
					...released2240.transcript.diarization,
					enabled: true,
					provider: "deepgram",
				},
			},
		}).settings;
	const releasedExport = (diarization: { enabled: boolean; provider: string }) =>
		JSON.stringify({
			...released2240Export,
			settings: {
				...released2240Export.settings,
				transcript: {
					...released2240Export.settings.transcript,
					diarization: {
						...released2240Export.settings.transcript.diarization,
						...diarization,
					},
				},
			},
		});
	const imported = (current: IPodNotesSettings, file: string) => {
		const parsed = parseImport(file);
		if (!parsed.ok) throw new Error(parsed.error);
		return mergeImportedSettings(current, parsed.settings);
	};

	it("exports the provider and model, and gives versions up to 2.24.0 Deepgram only for a Deepgram library", () => {
		const settings = releasedDeepgramLibrary();
		settings.transcript.model = "nova-3";

		const { settings: exported } = serializeSettings(settings, {}, "2.25.0", NOW, new Map());

		expect(exported.transcript).toEqual({
			path: released2240.transcript.path,
			template: released2240.transcript.template,
			provider: "deepgram",
			model: "nova-3",
			serverUrl: "",
			paragraphLength: "default",
			diarization: {
				enabled: true,
				provider: "deepgram",
				speakerTemplate: "**{{speaker}}:** ",
			},
		});

		settings.transcript.provider = "elevenlabs";
		const { settings: elevenLabs } = serializeSettings(settings, {}, "2.25.0", NOW, new Map());
		expect(elevenLabs.transcript?.diarization).toMatchObject({ provider: "openai" });
	});

	it("imports the provider and model a file names, also ones this version does not have", () => {
		const settings = makeSettings();
		settings.transcript.provider = "assemblyai";
		settings.transcript.model = "universal-3-6-pro";
		const file = JSON.stringify(serializeSettings(settings, {}, "2.26.0", NOW, new Map()));

		const { transcript } = imported(makeSettings(), file);

		expect([transcript.provider, transcript.model]).toEqual([
			"assemblyai",
			"universal-3-6-pro",
		]);
	});

	it("carries an OpenAI-compatible server's address and model to the library that imports it", () => {
		const settings = makeSettings();
		settings.transcript.provider = "openai-compatible";
		settings.transcript.model = "whisper-large-v3-turbo";
		settings.transcript.serverUrl = "http://192.168.1.20:8000/v1";
		const file = JSON.stringify(serializeSettings(settings, {}, "2.25.0", NOW, new Map()));

		const { transcript } = imported(makeSettings(), file);

		expect([transcript.provider, transcript.model, transcript.serverUrl]).toEqual([
			"openai-compatible",
			"whisper-large-v3-turbo",
			"http://192.168.1.20:8000/v1",
		]);
	});

	it("carries paragraphLength on export/import, preserves current choice when omitted, and defaults unknown values", () => {
		const settings = makeSettings();
		settings.transcript.paragraphLength = "short";
		const exported = serializeSettings(settings, {}, "2.26.0", NOW, new Map());
		expect(exported.settings.transcript?.paragraphLength).toBe("short");

		expect(imported(makeSettings(), JSON.stringify(exported)).transcript.paragraphLength).toBe(
			"short",
		);

		const current = makeSettings();
		current.transcript.paragraphLength = "per-segment";
		expect(
			imported(current, JSON.stringify(released2240Export)).transcript.paragraphLength,
		).toBe("per-segment");

		const invalidFile = JSON.stringify({
			...exported,
			settings: {
				...exported.settings,
				transcript: { ...exported.settings.transcript, paragraphLength: "unknown-preset" },
			},
		});
		expect(imported(current, invalidFile).transcript.paragraphLength).toBe("default");
	});

	it("imports a 2.24.0 export that labels speakers with Deepgram as Deepgram, on its recommended model", () => {
		const current = makeSettings();
		current.transcript.provider = "openai";
		current.transcript.model = "gpt-transcribe";

		const { transcript } = imported(current, JSON.stringify(released2240Export));

		expect(released2240Export.settings.transcript.diarization).toMatchObject({
			enabled: true,
			provider: "deepgram",
		});
		expect(transcript.provider).toBe("deepgram");
		expect(transcript.model).toBe("");
		expect(transcript.diarization.enabled).toBe(true);
	});

	it.each([
		["speaker labels with OpenAI", { enabled: true, provider: "openai" }],
		["Deepgram picked while speaker labels are off", { enabled: false, provider: "deepgram" }],
	])("a 2.24.0 export with %s keeps this library's provider and model", (_state, diarization) => {
		const current = makeSettings();
		current.transcript.provider = "deepgram";
		current.transcript.model = "nova-3";

		const { transcript } = imported(current, releasedExport(diarization));

		expect([transcript.provider, transcript.model]).toEqual(["deepgram", "nova-3"]);
		expect(transcript.diarization.enabled).toBe(diarization.enabled);
	});

	it.each([
		[
			"this version's export",
			() => {
				const settings = makeSettings();
				settings.transcript.diarization.enabled = false;
				return serializeSettings(settings, {}, "2.25.0", NOW, new Map());
			},
		],
		[
			"a 2.24.0 export that names OpenAI there",
			() => JSON.parse(releasedExport({ enabled: false, provider: "openai" })),
		],
	])(
		"importing %s leaves the provider field of versions up to 2.24.0 as the library stored it",
		(_file, file) => {
			const current = releasedDeepgramLibrary();

			const { transcript } = imported(current, JSON.stringify(file()));

			expect(transcript.diarization).toEqual({
				enabled: false,
				provider: "deepgram",
				speakerTemplate: "**{{speaker}}:** ",
			});
		},
	);
});

describe("describeSecrets (#168)", () => {
	it("names only the secrets that actually hold a value", () => {
		expect(describeSecrets({})).toEqual([]);
		expect(describeSecrets({ openAI: "sk" })).toEqual(["OpenAI API key"]);
		expect(describeSecrets({ deepgram: "dg" })).toEqual(["Deepgram API key"]);
		expect(
			describeSecrets({
				openAI: "sk",
				deepgram: "dg",
				elevenLabs: "el",
				openRouter: "or",
				openAICompatible: "server",
			}),
		).toEqual([
			"OpenAI API key",
			"Deepgram API key",
			"ElevenLabs API key",
			"OpenRouter API key",
			"OpenAI-compatible server API key",
		]);
	});

	it("ignores whitespace-only secrets", () => {
		expect(describeSecrets({ openAI: "   " })).toEqual([]);
	});
});
