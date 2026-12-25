// @vitest-environment jsdom
import { get } from "svelte/store";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { Notice, type SecretStorage } from "obsidian";
import * as obsidian from "obsidian";
import { DEFAULT_SETTINGS } from "./constants";
import PodNotes from "./main";
import * as privateFeedUrls from "./utility/privateFeedUrl";
import { getProgressKey } from "./utility/episodeKey";
import { getPlayedEpisode } from "./utility/episodeStatus";
import type { Episode } from "./types/Episode";
import * as persistenceMerge from "./persistence/merge";
import { encodePodNotesData } from "./persistence/podNotesData";
import * as podNotesData from "./persistence/podNotesData";
import { PlayerController } from "./player/PlayerController";
import { CredentialRepository } from "./services/CredentialRepository";
import { FeedUrlRepository } from "./services/FeedUrlRepository";
import {
	needsPrivateFeedAddress,
	resolveFeedUrl,
	setPrivateFeedAddress,
} from "./services/privateFeeds";
import { attachDataFileWriter, dataFileText, manualClock } from "../tests/mocks/dataFileWriter";
import { FakeDocument } from "../tests/mocks/fakeMedia";
import released2200 from "../tests/fixtures/persistence/released-2.20.0.json";
import released2211 from "../tests/fixtures/persistence/released-2.21.1.json";
import released2240 from "../tests/fixtures/persistence/released-2.24.0.json";

function memorySecretStorage(initial: Record<string, string> = {}) {
	const values = new Map(Object.entries(initial));
	const storage = {
		getSecret: vi.fn((id: string) => values.get(id) ?? null),
		setSecret: vi.fn((id: string, value: string) => values.set(id, value)),
		listSecrets: vi.fn(() => [...values.keys()]),
	} as unknown as SecretStorage;
	return { storage, values };
}

function makePlugin(
	saveData: (data: unknown) => Promise<void> = vi.fn().mockResolvedValue(undefined),
	{ dataFileExists = false } = {},
): PodNotes {
	const { storage } = memorySecretStorage();
	const plugin = Object.create(PodNotes.prototype) as PodNotes;
	let disk: unknown = JSON.parse(
		JSON.stringify(encodePodNotesData(structuredClone(DEFAULT_SETTINGS))),
	);
	Object.assign(plugin, {
		app: {
			secretStorage: storage,
			vault: {
				adapter: {
					exists: vi.fn().mockResolvedValue(dataFileExists),
					read: vi.fn(async () => dataFileText(disk)),
				},
			},
		},
		manifest: { dir: ".obsidian/plugins/podnotes" },
		credentials: new CredentialRepository(storage),
		isReady: true,
		settings: structuredClone(DEFAULT_SETTINGS),
		persistenceUnknownFields: {},
		loadData: vi.fn(async () => structuredClone(disk)),
		saveData: async (data: unknown) => {
			await saveData(data);
			disk = structuredClone(data);
		},
	});
	attachDataFileWriter(plugin);
	return plugin;
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

it("merges a valid readback replacement without a failure Notice and writes once more", async () => {
	const notice = vi.spyOn(obsidian, "Notice");
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	const plugin = makePlugin();
	const clock = manualClock();
	attachDataFileWriter(plugin, clock);
	const external = encodePodNotesData(structuredClone(DEFAULT_SETTINGS));
	external.savedFeeds = {
		Synced: { title: "Synced", url: "https://example.com/synced.xml", artworkUrl: "" },
	};
	const write = plugin.saveData.bind(plugin);
	const save = vi.fn(write).mockImplementationOnce(async () => write(external));
	Object.assign(plugin, { saveData: save });
	plugin.settings.skipForwardLength = 25;

	await saveInBackground(plugin);
	await plugin.flushSaves();

	expect(notice).not.toHaveBeenCalled();
	expect(await plugin.loadData()).toMatchObject({
		skipForwardLength: 25,
		savedFeeds: external.savedFeeds,
	});
	expect(plugin.settings.savedFeeds).toEqual(external.savedFeeds);
	expect(save).toHaveBeenCalledTimes(2);
	expect(clock.pending()).toBe(0);
});

describe("when the file replacing a save is half written at the readback", () => {
	function replacedMidway() {
		const plugin = makePlugin();
		const synced = encodePodNotesData(structuredClone(DEFAULT_SETTINGS));
		synced.savedFeeds = {
			Synced: { title: "Synced", url: "https://example.com/synced.xml", artworkUrl: "" },
		};
		const disk = { text: dataFileText(encodePodNotesData(plugin.settings)) };
		const parsed = async () => {
			try {
				return JSON.parse(disk.text);
			} catch {
				return undefined;
			}
		};
		Object.assign(plugin, {
			loadData: vi.fn(parsed),
			saveData: vi
				.fn(async (data: unknown) => void (disk.text = dataFileText(data)))
				.mockImplementationOnce(async () => {
					disk.text = dataFileText(synced).slice(0, 100);
					setTimeout(() => (disk.text = dataFileText(synced)), 10);
				}),
		});
		Object.assign(plugin.app.vault.adapter, {
			exists: vi.fn().mockResolvedValue(true),
			read: vi.fn(async () => disk.text),
		});
		plugin.settings.skipForwardLength = 25;
		return { plugin, disk };
	}
	const both = { skipForwardLength: 25, savedFeeds: { Synced: { title: "Synced" } } };

	it("saves the merge without a failure Notice", async () => {
		const notice = vi.spyOn(obsidian, "Notice");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { plugin, disk } = replacedMidway();

		await saveInBackground(plugin);
		await plugin.flushSaves();

		expect(notice.mock.calls).toEqual([]);
		expect(JSON.parse(disk.text)).toMatchObject(both);
		expect(plugin.settings).toMatchObject(both);
	});

	it("resolves a strict save, so an import is not rolled back", async () => {
		const { plugin, disk } = replacedMidway();

		await expect(plugin.saveSettingsStrict()).resolves.toBeUndefined();

		expect(JSON.parse(disk.text)).toMatchObject(both);
	});

	it("saves the edit when PodNotes is turned off meanwhile", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { plugin, disk } = replacedMidway();

		await plugin.saveSettings();
		await settled();
		await (plugin as unknown as { writer: { unload(): Promise<void> } }).writer.unload();
		await vi.waitFor(() => JSON.parse(disk.text));

		expect(JSON.parse(disk.text)).toMatchObject(both);
	});
});

it("writes nothing more when the file that replaced a save holds it as written", async () => {
	const plugin = makePlugin();
	const write = plugin.saveData.bind(plugin);
	const save = vi.fn(write).mockImplementationOnce(async (data) => {
		const synced = JSON.parse(JSON.stringify(data));
		synced.savedFeeds = {
			Synced: { title: "Synced", url: "https://example.com/synced.xml", artworkUrl: "" },
		};
		await write(synced);
	});
	Object.assign(plugin, { saveData: save });
	plugin.settings.skipForwardLength = 25;

	await plugin.saveSettingsStrict();

	expect(save).toHaveBeenCalledTimes(1);
	expect(Object.keys(plugin.settings.savedFeeds)).toEqual(["Synced"]);
});

describe("when a synced private feed address is in data.json during a save", () => {
	const rawUrl = "https://private.example/feed.xml?auth=SYNCED_SENTINEL";

	async function loaded() {
		const plugin = makePlugin();
		await plugin.loadSettings();
		const clock = manualClock();
		attachDataFileWriter(plugin, clock);
		return { plugin, clock, write: plugin.saveData.bind(plugin) };
	}

	function withPrivateFeed(file: unknown) {
		const synced = JSON.parse(JSON.stringify(file));
		synced.savedFeeds = { Private: { title: "Private", url: rawUrl, artworkUrl: "" } };
		return synced;
	}

	it("fails a write that left the file as it was once, and retries it later", async () => {
		const notice = vi.spyOn(obsidian, "Notice");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { plugin, clock, write } = await loaded();
		await write(withPrivateFeed(await plugin.loadData()));
		let failing = true;
		const save = vi.fn(async (data: unknown) => {
			if (!failing) return write(data);
			// Obsidian's saveData resolves when its write fails. A save that keeps
			// writing stops here.
			if (save.mock.calls.length > 3) throw new Error("PodNotes kept writing");
		});
		Object.assign(plugin, { saveData: save });
		plugin.settings.defaultVolume = 0.4;

		await saveInBackground(plugin);
		expect(notice.mock.calls).toEqual([["PodNotes could not save your changes."]]);
		expect(save).toHaveBeenCalledTimes(1);
		expect(clock.delays).toEqual([10_000]);

		failing = false;
		clock.advance(10_000);
		clock.runAll();
		await settled();

		const disk = await plugin.loadData();
		expect(disk).toMatchObject({
			defaultVolume: 0.4,
			savedFeeds: { Private: { url: "podnotes-private-feed:Private" } },
		});
		expect(resolveFeedUrl(disk.savedFeeds.Private, plugin.feedUrls)).toBe(rawUrl);
		expect(notice).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledTimes(2);
	});

	it("writes the file that replaced a save protected, even when it holds every edit", async () => {
		const notice = vi.spyOn(obsidian, "Notice");
		const { plugin, write } = await loaded();
		const save = vi
			.fn(write)
			.mockImplementationOnce(async (data) => write(withPrivateFeed(data)));
		Object.assign(plugin, { saveData: save });
		plugin.settings.defaultVolume = 0.4;

		await plugin.saveSettingsStrict();

		const disk = await plugin.loadData();
		expect(JSON.stringify(disk)).not.toContain("SYNCED_SENTINEL");
		expect(disk).toMatchObject({
			defaultVolume: 0.4,
			savedFeeds: { Private: { url: "podnotes-private-feed:Private" } },
		});
		expect(resolveFeedUrl(disk.savedFeeds.Private, plugin.feedUrls)).toBe(rawUrl);
		expect(resolveFeedUrl(plugin.settings.savedFeeds.Private, plugin.feedUrls)).toBe(rawUrl);
		expect(save).toHaveBeenCalledTimes(2);
		expect(notice).not.toHaveBeenCalled();
	});

	it("writes the earlier file protected again when only an address copied into it is raw", async () => {
		const plugin = makePlugin();
		const write = plugin.saveData.bind(plugin);
		const copied = (address: string) => `copied from ${address} on another device`;
		await write({ ...withPrivateFeed(await plugin.loadData()), copiedNote: copied(rawUrl) });
		await plugin.loadSettings();
		const clock = manualClock();
		attachDataFileWriter(plugin, clock);
		const earlier = await plugin.loadData();
		expect(earlier.copiedNote).toBe(copied("podnotes-private-feed:Private"));
		const save = vi
			.fn(write)
			.mockImplementationOnce(async () => write({ ...earlier, copiedNote: copied(rawUrl) }));
		Object.assign(plugin, { saveData: save });
		const notice = vi.spyOn(obsidian, "Notice");
		plugin.settings.defaultVolume = 0.4;

		await saveInBackground(plugin);
		await plugin.flushSaves();

		expect(notice).not.toHaveBeenCalled();
		const disk = await plugin.loadData();
		expect(JSON.stringify(disk)).not.toContain("SYNCED_SENTINEL");
		expect(disk).toMatchObject({
			defaultVolume: 0.4,
			copiedNote: copied("podnotes-private-feed:Private"),
			savedFeeds: { Private: { url: "podnotes-private-feed:Private" } },
		});
		expect(resolveFeedUrl(disk.savedFeeds.Private, plugin.feedUrls)).toBe(rawUrl);
		expect(save).toHaveBeenCalledTimes(2);
		expect(clock.pending()).toBe(0);
	});
});

describe("private addresses adopted from sync", () => {
	it("protects each incoming raw address on disk once without a local save", async () => {
		const plugin = makePlugin();
		await plugin.loadSettings();
		const clock = manualClock();
		attachDataFileWriter(plugin, clock);
		const externalWrite = plugin.saveData.bind(plugin);
		const save = vi.fn(externalWrite);
		Object.assign(plugin, { saveData: save });

		for (let incoming = 1; incoming <= 3; incoming++) {
			const address = `https://priv3.supercast.com/feeds/ADOPTED_SENTINEL_${incoming}`;
			await externalWrite({
				...structuredClone(released2211),
				savedFeeds: { Private: { title: "Private", url: address, artworkUrl: "" } },
				copiedNote: `from ${address}`,
			});

			await plugin.onExternalSettingsChange();
			await settled();

			const disk = await plugin.loadData();
			expect(JSON.stringify(disk)).not.toContain("ADOPTED_SENTINEL");
			expect(disk).toMatchObject({
				savedFeeds: { Private: { url: "podnotes-private-feed:Private" } },
				copiedNote: "from podnotes-private-feed:Private",
			});
			expect(resolveFeedUrl(disk.savedFeeds.Private, plugin.feedUrls)).toBe(address);
			expect(save).toHaveBeenCalledTimes(incoming);
			await plugin.onExternalSettingsChange();
			clock.advance(30_000);
			clock.runAll();
			await settled();
			expect(save).toHaveBeenCalledTimes(incoming);
			expect(clock.pending()).toBe(0);
		}
	});

	it("keeps one reference for an address that keeps arriving raw, also after a restart", async () => {
		const plugin = makePlugin();
		await plugin.loadSettings();
		attachDataFileWriter(plugin);
		const externalWrite = plugin.saveData.bind(plugin);
		const save = vi.fn(externalWrite);
		Object.assign(plugin, { saveData: save });
		const storage = plugin.app.secretStorage;
		const address = "https://priv3.supercast.com/feeds/REPEATED_SENTINEL";

		for (let incoming = 1; incoming <= 3; incoming++) {
			await externalWrite({
				...structuredClone(released2211),
				savedFeeds: { Private: { title: "Private", url: address, artworkUrl: "" } },
				incoming,
			});
			await Promise.all([
				plugin.onExternalSettingsChange(),
				plugin.onExternalSettingsChange(),
			]);
			await settled();
			expect(save).toHaveBeenCalledTimes(incoming);
		}

		const disk = await plugin.loadData();
		expect(JSON.stringify(disk)).not.toContain("REPEATED_SENTINEL");
		const reference = disk.savedFeeds.Private.urlSecretId;
		expect(storage.listSecrets()).toEqual([reference]);

		const restarted = makePlugin(vi.fn().mockResolvedValue(undefined), {
			dataFileExists: true,
		});
		Object.assign(restarted, { app: { ...restarted.app, secretStorage: storage } });
		await restarted.saveData(disk);
		await restarted.loadSettings();
		expect(storage.listSecrets()).toEqual([reference]);
		expect(resolveFeedUrl(restarted.settings.savedFeeds.Private, restarted.feedUrls)).toBe(
			address,
		);
	});

	it("protects a copied address even when the decoded document equals memory", async () => {
		const plugin = makePlugin();
		const address = "https://private.example/feed.xml?auth=COPIED_ADOPTION_SENTINEL";
		const externalWrite = plugin.saveData.bind(plugin);
		await externalWrite({
			...encodePodNotesData(structuredClone(DEFAULT_SETTINGS)),
			savedFeeds: { Private: { title: "Private", url: address, artworkUrl: "" } },
			copiedNote: `from ${address}`,
		});
		await plugin.loadSettings();
		attachDataFileWriter(plugin);
		const protectedData = await plugin.loadData();
		await externalWrite({ ...protectedData, copiedNote: `from ${address}` });
		const save = vi.fn(externalWrite);
		Object.assign(plugin, { saveData: save });

		await plugin.onExternalSettingsChange();
		await settled();

		expect(await plugin.loadData()).toEqual(protectedData);
		expect(save).toHaveBeenCalledTimes(1);
	});

	it("does not rewrite a 2.21.1 document just to add its library id", async () => {
		const plugin = makePlugin();
		await plugin.loadSettings();
		attachDataFileWriter(plugin);
		const externalWrite = plugin.saveData.bind(plugin);
		await externalWrite(structuredClone(released2211));
		const save = vi.fn(externalWrite);
		Object.assign(plugin, { saveData: save });

		await plugin.onExternalSettingsChange();
		await settled();

		expect(plugin.settings.playedEpisodes["PRIV2 Both::PRIV2 Episode"].time).toBe(30);
		const fromFeed = { ...plugin.settings.currentEpisode!, guid: "priv2-episode" };
		expect(getPlayedEpisode(plugin.settings.playedEpisodes, fromFeed)?.time).toBe(30);
		expect(await plugin.loadData()).toEqual(released2211);
		expect(save).not.toHaveBeenCalled();
	});

	it("does not save a public or already protected adoption", async () => {
		const plugin = makePlugin();
		await plugin.loadSettings();
		attachDataFileWriter(plugin);
		const externalWrite = plugin.saveData.bind(plugin);
		const save = vi.fn(externalWrite);
		Object.assign(plugin, { saveData: save });
		for (const url of ["https://example.com/feed.xml", "podnotes-private-feed:Private"]) {
			await externalWrite({
				...encodePodNotesData(structuredClone(DEFAULT_SETTINGS)),
				savedFeeds: { Private: { title: "Private", url, artworkUrl: "" } },
			});
			await plugin.onExternalSettingsChange();
			await settled();
			expect(plugin.settings.savedFeeds.Private.url).toBe(url);
			expect(save).not.toHaveBeenCalled();
		}
	});
});

it("takes in the file a save read back before one that lands after it", async () => {
	const notice = vi.spyOn(obsidian, "Notice");
	const plugin = makePlugin();
	const write = plugin.saveData.bind(plugin);
	const library = (libraryId: string, title: string) => {
		const file = encodePodNotesData(structuredClone(DEFAULT_SETTINGS), { libraryId });
		file.savedFeeds = {
			[title]: { title, url: `https://example.com/${title}.xml`, artworkUrl: "" },
		};
		return file;
	};
	const save = vi.fn(write).mockImplementationOnce(async () => {
		await write(library("", "A"));
		// Another device's library lands after the save read the file back.
		vi.mocked(plugin.loadData).mockImplementationOnce(async () => {
			await write(library("2026-10-15T00:00:00.000Z other", "B"));
			return library("2026-10-15T00:00:00.000Z other", "B");
		});
	});
	Object.assign(plugin, { saveData: save });
	plugin.settings.defaultVolume = 0.4;

	await plugin.saveSettingsStrict();

	expect(notice).not.toHaveBeenCalled();
	expect(Object.keys(plugin.settings.savedFeeds)).toEqual(["A", "B"]);
	expect(await plugin.loadData()).toMatchObject({
		defaultVolume: 0.4,
		savedFeeds: { A: { title: "A" }, B: { title: "B" } },
	});
});

/** A released library with no API key and no speaker labels, as this version saves it. */
function savedByThisVersion(released: Record<string, unknown>): Record<string, unknown> {
	const data: Record<string, unknown> = {
		libraryId: "",
		...structuredClone(released),
		headsetPreviousTrack: "captureTimestamp",
		headsetNextTrack: "skipForward",
		elevenLabsSecretId: "",
		openRouterSecretId: "",
		openAICompatibleSecretId: "",
		transcript: {
			...(released.transcript as object),
			provider: "elevenlabs",
			model: "",
			serverUrl: "",
			paragraphLength: "default",
		},
	};
	delete data.feedCache;
	return data;
}

async function saveInBackground(plugin: PodNotes): Promise<void> {
	void plugin.saveSettings();
	await settled();
}

afterEach(() => {
	vi.restoreAllMocks();
});

it("does not decode its own saved document again during a settings session", async () => {
	const plugin = makePlugin();
	const decode = vi.spyOn(podNotesData, "decodePodNotesData");
	await plugin.loadSettings();
	expect(decode).toHaveBeenCalledTimes(1);
	decode.mockClear();

	for (const seconds of [20, 30, 45]) {
		plugin.settings.skipBackwardLength = seconds;
		await plugin.saveSettingsStrict();
		await plugin.onExternalSettingsChange();
		expect(await plugin.loadData()).toMatchObject({ skipBackwardLength: seconds });
	}

	expect(plugin.settings.skipBackwardLength).toBe(45);
	expect(decode).toHaveBeenCalledTimes(0);
});

describe("save refusal recovery", () => {
	function recovering() {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData, { dataFileExists: true });
		plugin.settings.savedFeeds = {
			Recovery: {
				title: "Recovery",
				url: "https://example.com/recovery.xml",
				artworkUrl: "",
			},
		};
		const readable = encodePodNotesData(plugin.settings);
		const state: { blocked: boolean; disk: unknown } = { blocked: false, disk: readable };
		const loadData = vi.fn(async () => (state.blocked ? null : structuredClone(state.disk)));
		Object.assign(plugin, {
			loadData,
			saveData: async (data: unknown) => {
				await saveData(data);
				state.disk = structuredClone(data);
			},
		});
		Object.assign(plugin.app.vault.adapter, {
			exists: vi.fn(async () => state.disk !== null),
			read: vi.fn(async () => {
				if (state.blocked) throw new Error("read outage");
				return dataFileText(state.disk);
			}),
		});
		const clock = manualClock();
		attachDataFileWriter(plugin, clock);
		const notices = vi.spyOn(obsidian, "Notice");
		return { plugin, state, readable, saveData, loadData, clock, notices };
	}

	it.each([1, 99])(
		"#429 stops periodic reads for schema %s and reports the required action once",
		async (schemaVersion) => {
			const { plugin, state, readable, saveData, loadData, clock, notices } = recovering();
			state.disk = { ...readable, schemaVersion };
			plugin.settings.skipForwardLength = 25;
			await saveInBackground(plugin);
			const reads = loadData.mock.calls.length;
			for (let i = 0; i < 6; i++) {
				clock.advance(10_000);
				clock.runAll();
				await settled();
			}
			expect.soft(loadData).toHaveBeenCalledTimes(reads);
			expect.soft(notices).toHaveBeenCalledTimes(1);
			expect
				.soft(notices.mock.calls[0]?.[0])
				.toMatch(schemaVersion === 99 ? /updat.*PodNotes/i : /reload|restart/i);
			expect(saveData).not.toHaveBeenCalled();
			expect(state.disk).toEqual({ ...readable, schemaVersion });
		},
	);

	it("#430 strict saves recover the read before rejecting an import or key selection", async () => {
		const { plugin, state, saveData, notices } = recovering();
		state.blocked = true;
		await plugin.onExternalSettingsChange();
		await plugin.onExternalSettingsChange();
		expect(notices).toHaveBeenCalledTimes(1);
		expect(saveData).not.toHaveBeenCalled();
		state.blocked = false;
		plugin.settings.openAISecretId = "podnotes-openai-api-key";
		await plugin.saveSettingsStrict();
		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData.mock.lastCall?.[0]).toMatchObject({
			openAISecretId: "podnotes-openai-api-key",
			savedFeeds: { Recovery: { title: "Recovery" } },
		});
	});

	it("#431 flushes a pending edit immediately once a runtime read recovers", async () => {
		const { plugin, state, saveData } = recovering();
		state.blocked = true;
		plugin.settings.skipForwardLength = 25;
		await saveInBackground(plugin);
		expect(saveData).not.toHaveBeenCalled();
		state.blocked = false;
		await plugin.flushSaves();
		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData.mock.lastCall?.[0]).toMatchObject({ skipForwardLength: 25 });
	});

	it("#431 restores the idle library once when the unreadable file is moved away", async () => {
		const { plugin, state, saveData, clock } = recovering();
		state.blocked = true;
		await plugin.onExternalSettingsChange();
		expect(saveData).not.toHaveBeenCalled();
		state.blocked = false;
		state.disk = null;
		await plugin.onExternalSettingsChange();
		clock.advance(10_000);
		clock.runAll();
		await settled();
		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData.mock.lastCall?.[0]).toMatchObject({
			savedFeeds: { Recovery: { title: "Recovery" } },
		});
		clock.advance(10_000);
		clock.runAll();
		await settled();
		expect(saveData).toHaveBeenCalledTimes(1);
	});

	it("#431 recovers an idle read outage without a file event or an edit", async () => {
		const { plugin, state, saveData, clock, notices } = recovering();
		state.blocked = true;
		await plugin.onExternalSettingsChange();
		clock.advance(10_000);
		clock.runAll();
		await settled();
		expect(notices).toHaveBeenCalledTimes(1);
		expect(saveData).not.toHaveBeenCalled();
		state.blocked = false;
		clock.advance(10_000);
		clock.runAll();
		await settled();
		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData.mock.lastCall?.[0]).toMatchObject({
			savedFeeds: { Recovery: { title: "Recovery" } },
		});
		clock.advance(10_000);
		clock.runAll();
		await settled();
		expect(saveData).toHaveBeenCalledTimes(1);
	});

	it("#432 asks for readable startup data and a reload without writing defaults", async () => {
		const { plugin, state, saveData, loadData, notices, clock } = recovering();
		state.blocked = true;
		await plugin.loadSettings();
		attachDataFileWriter(plugin, clock);
		expect
			.soft(notices.mock.calls[0]?.[0])
			.toMatch(
				/(?:make|restore)[^.]+(?:read|access)[^.]+(?:reload|restart)|(?:readable|read access)[^.]+(?:reload|restart)/i,
			);
		state.blocked = false;
		loadData.mockClear();
		plugin.settings.skipForwardLength = 25;
		await saveInBackground(plugin);
		await plugin.flushSaves();
		await expect(plugin.saveSettingsStrict()).rejects.toThrow();
		expect(loadData).not.toHaveBeenCalled();
		expect(saveData).not.toHaveBeenCalled();
		expect(clock.pending()).toBe(0);
	});

	it("retries a file with an invalid schema version until it reads, then writes the library once", async () => {
		const { plugin, state, readable, saveData, clock, notices } = recovering();
		state.disk = { ...readable, schemaVersion: "two" };
		await plugin.onExternalSettingsChange();
		expect(notices.mock.calls[0]?.[0]).toMatch(/could not read/);

		state.disk = readable;
		clock.advance(10_000);
		clock.runAll();
		await settled();
		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData.mock.lastCall?.[0]).toMatchObject({
			savedFeeds: { Recovery: { title: "Recovery" } },
		});
	});

	it("starts no recovery write when the window unloads during its read", async () => {
		const { plugin, state, saveData, loadData, clock, notices } = recovering();
		state.blocked = true;
		await plugin.onExternalSettingsChange();
		state.blocked = false;
		let release = () => {};
		loadData.mockImplementationOnce(async () => {
			await new Promise<void>((resolve) => (release = resolve));
			return structuredClone(state.disk);
		});

		const flushing = plugin.flushSaves();
		await vi.waitFor(() => expect(loadData).toHaveBeenCalledTimes(2));
		Object.assign(plugin, { closing: "window-unloading" });
		release();
		await flushing;

		expect(saveData).not.toHaveBeenCalled();
		expect(notices.mock.calls.map(([message]) => message)).toEqual([
			"PodNotes could not read .obsidian/plugins/podnotes/data.json, so it leaves the file unchanged. It tries again automatically and saves your changes once the file can be read.",
		]);
		expect(clock.pending()).toBe(0);
	});
});

describe("PodNotes persistence integration", () => {
	it("loads legacy JSON dates as Date instances", async () => {
		const plugin = makePlugin();
		Object.assign(plugin, {
			loadData: vi.fn().mockResolvedValue({
				currentEpisode: {
					title: "Restored",
					streamUrl: "restored.mp3",
					url: "",
					description: "",
					content: "",
					podcastName: "Podcast",
					episodeDate: "2024-03-01T10:05:03.000Z",
				},
			}),
		});

		await plugin.loadSettings();

		expect(plugin.settings.currentEpisode?.episodeDate).toEqual(
			new Date("2024-03-01T10:05:03.000Z"),
		);
	});

	it("refuses future data before any save can overwrite it", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData);
		Object.assign(plugin, {
			loadData: vi.fn().mockResolvedValue({ schemaVersion: 3 }),
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(plugin.loadSettings()).rejects.toThrow(/schema v3/);
		expect(saveData).not.toHaveBeenCalled();
	});

	it("writes schema v2, canonical dates, and preserved unknown fields", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData);
		plugin.settings.currentEpisode = {
			title: "Current",
			streamUrl: "current.mp3",
			url: "",
			description: "",
			content: "",
			podcastName: "Podcast",
			episodeDate: new Date("2024-03-01T10:05:03.000Z"),
		};
		Object.assign(plugin, { persistenceUnknownFields: { retained: { enabled: true } } });

		await plugin.saveSettingsStrict();

		expect(saveData).toHaveBeenCalledWith(
			expect.objectContaining({
				schemaVersion: 2,
				retained: { enabled: true },
				currentEpisode: expect.objectContaining({
					episodeDate: "2024-03-01T10:05:03.000Z",
				}),
			}),
		);
	});

	it("moves legacy credentials into SecretStorage before writing schema v2", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const { storage, values } = memorySecretStorage();
		const plugin = makePlugin(saveData);
		Object.assign(plugin, {
			app: { ...plugin.app, secretStorage: storage },
			credentials: new CredentialRepository(storage),
			loadData: vi.fn().mockResolvedValue({
				schemaVersion: 1,
				openAIApiKey: "sk-legacy",
				diarizationApiKey: "dg-legacy",
				retained: true,
			}),
		});

		await plugin.loadSettings();

		expect(values.get("podnotes-openai-api-key")).toBe("sk-legacy");
		expect(values.get("podnotes-deepgram-api-key")).toBe("dg-legacy");
		expect(plugin.settings.openAISecretId).toBe("podnotes-openai-api-key");
		expect(plugin.settings.deepgramSecretId).toBe("podnotes-deepgram-api-key");
		expect(saveData).toHaveBeenCalledTimes(1);
		const persisted = saveData.mock.calls[0][0] as Record<string, unknown>;
		expect(persisted).toEqual(
			expect.objectContaining({
				schemaVersion: 2,
				openAISecretId: "podnotes-openai-api-key",
				deepgramSecretId: "podnotes-deepgram-api-key",
				retained: true,
			}),
		);
		expect(persisted).not.toHaveProperty("openAIApiKey");
		expect(persisted).not.toHaveProperty("diarizationApiKey");
	});

	it("names exactly the legacy keys it moved into SecretStorage", async () => {
		const notice = vi.spyOn(obsidian, "Notice");
		const migrate = async (legacy: Record<string, string>) => {
			notice.mockClear();
			const { storage } = memorySecretStorage();
			const plugin = makePlugin();
			Object.assign(plugin, {
				app: { ...plugin.app, secretStorage: storage },
				credentials: new CredentialRepository(storage),
				loadData: vi.fn().mockResolvedValue({ schemaVersion: 1, ...legacy }),
			});
			await plugin.loadSettings();
			return notice.mock.calls;
		};

		expect(await migrate({ openAIApiKey: "sk", diarizationApiKey: "dg" })).toEqual([
			["Moved your OpenAI and Deepgram API keys into Obsidian SecretStorage."],
		]);
		expect(await migrate({ diarizationApiKey: "dg" })).toEqual([
			["Moved your Deepgram API key into Obsidian SecretStorage."],
		]);
	});

	it("says its API keys could not move when only a Deepgram key fails to migrate", async () => {
		const notice = vi.spyOn(obsidian, "Notice");
		const storage = {
			getSecret: vi.fn(() => null),
			setSecret: vi.fn(() => {
				throw new Error("keychain unavailable");
			}),
			listSecrets: vi.fn(() => []),
		} as unknown as SecretStorage;
		const plugin = makePlugin();
		Object.assign(plugin, {
			app: { ...plugin.app, secretStorage: storage },
			credentials: new CredentialRepository(storage),
			loadData: vi.fn().mockResolvedValue({ schemaVersion: 1, diarizationApiKey: "dg" }),
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(plugin.loadSettings()).rejects.toThrow("keychain unavailable");
		expect(notice.mock.calls).toEqual([
			[
				"PodNotes could not securely migrate its API keys. Your existing data was kept unchanged. Restart PodNotes to retry.",
				0,
			],
		]);
	});

	it("leaves legacy data untouched when SecretStorage migration fails", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const raw = { schemaVersion: 1, openAIApiKey: "sk", defaultVolume: 0.3 };
		const storage = {
			getSecret: vi.fn(() => null),
			setSecret: vi.fn(() => {
				throw new Error("keychain unavailable");
			}),
			listSecrets: vi.fn(() => []),
		} as unknown as SecretStorage;
		const plugin = makePlugin(saveData);
		Object.assign(plugin, {
			app: { ...plugin.app, secretStorage: storage },
			credentials: new CredentialRepository(storage),
			loadData: vi.fn().mockResolvedValue(raw),
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(plugin.loadSettings()).rejects.toThrow("keychain unavailable");
		expect(saveData).not.toHaveBeenCalled();
		expect(raw).toEqual({ schemaVersion: 1, openAIApiKey: "sk", defaultVolume: 0.3 });
	});

	it("does not save v2 when the second credential write fails", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const values = new Map<string, string>();
		const storage = {
			getSecret: vi.fn((id: string) => values.get(id) ?? null),
			setSecret: vi.fn((id: string, value: string) => {
				if (id.startsWith("podnotes-deepgram")) throw new Error("Deepgram write failed");
				values.set(id, value);
			}),
			listSecrets: vi.fn(() => [...values.keys()]),
		} as unknown as SecretStorage;
		const plugin = makePlugin(saveData);
		Object.assign(plugin, {
			app: { ...plugin.app, secretStorage: storage },
			credentials: new CredentialRepository(storage),
			loadData: vi.fn().mockResolvedValue({
				schemaVersion: 1,
				openAIApiKey: "sk-created",
				diarizationApiKey: "dg-fails",
			}),
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(plugin.loadSettings()).rejects.toThrow("Deepgram write failed");
		expect(values.get("podnotes-openai-api-key")).toBe("sk-created");
		expect(saveData).not.toHaveBeenCalled();
	});

	it("reuses an already-created secret after the v2 save fails and is retried", async () => {
		const { storage, values } = memorySecretStorage();
		const raw = { schemaVersion: 1, openAIApiKey: "sk-retry" };
		const first = makePlugin(vi.fn().mockRejectedValue(new Error("disk full")));
		Object.assign(first, {
			app: { ...first.app, secretStorage: storage },
			credentials: new CredentialRepository(storage),
			loadData: vi.fn().mockResolvedValue(raw),
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(first.loadSettings()).rejects.toThrow("disk full");
		expect(values.get("podnotes-openai-api-key")).toBe("sk-retry");

		const retrySave = vi.fn().mockResolvedValue(undefined);
		const retry = makePlugin(retrySave);
		Object.assign(retry, {
			app: { ...retry.app, secretStorage: storage },
			credentials: new CredentialRepository(storage),
			loadData: vi.fn().mockResolvedValue(raw),
		});
		await retry.loadSettings();

		expect(retry.settings.openAISecretId).toBe("podnotes-openai-api-key");
		expect(values.has("podnotes-openai-api-key-2")).toBe(false);
		expect(retrySave).toHaveBeenCalledWith(
			expect.objectContaining({
				schemaVersion: 2,
				openAISecretId: "podnotes-openai-api-key",
			}),
		);
	});

	it("writes timestamp links as the capture default on a new install", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData);
		Object.assign(plugin, { loadData: vi.fn().mockResolvedValue(null) });

		await plugin.loadSettings();

		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData).toHaveBeenCalledWith(
			expect.objectContaining({
				schemaVersion: 2,
				timestamp: { template: "- {{linktime}} ", offset: 0 },
			}),
		);
	});

	it("removes a private feed URL an earlier import left in data.json, then stops rewriting it", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData, { dataFileExists: true });
		const id = "podnotes-feed-url-00000000-0000-4000-8000-000000000000";
		const secretUrl = "https://private.example/feed.xml?auth=leaked";
		const { storage } = memorySecretStorage({ [id]: secretUrl });
		Object.assign(plugin, { app: { ...plugin.app, secretStorage: storage } });
		const leaked = JSON.parse(
			JSON.stringify(
				encodePodNotesData({
					...structuredClone(DEFAULT_SETTINGS),
					savedFeeds: {
						Private: {
							title: "Private",
							url: "podnotes-private-feed:Private",
							urlSecretId: id,
							artworkUrl: "",
						},
					},
					queue: {
						...DEFAULT_SETTINGS.queue,
						episodes: [
							{
								title: "Ep",
								streamUrl: "https://media.example/ep.mp3",
								url: "",
								description: "",
								content: "",
								podcastName: "Private",
							},
						],
					},
				}),
			),
		);
		leaked.queue.episodes[0].feedUrl = secretUrl;
		await plugin.saveData(leaked);
		saveData.mockClear();

		await plugin.loadSettings();
		const written = JSON.stringify(saveData.mock.calls.at(-1)?.[0]);
		expect(written).toContain('"feedUrl":"podnotes-private-feed:Private"');
		expect(written).not.toContain("auth=leaked");

		const writes = saveData.mock.calls.length;
		await plugin.loadSettings();
		expect(saveData).toHaveBeenCalledTimes(writes);
	});

	it("keeps every private feed secret data.json references, even where this version cannot read it", async () => {
		const unknownFieldId = "podnotes-feed-url-00000000-0000-4000-8000-000000000001";
		const droppedFeedId = "podnotes-feed-url-00000000-0000-4000-8000-000000000002";
		const orphanId = "podnotes-feed-url-00000000-0000-4000-8000-000000000003";
		const { storage, values } = memorySecretStorage({
			[unknownFieldId]: "https://private.example/a.xml?auth=a",
			[droppedFeedId]: "https://private.example/b.xml?auth=b",
			[orphanId]: "https://private.example/c.xml?auth=c",
		});
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData, { dataFileExists: true });
		Object.assign(plugin, {
			app: { ...plugin.app, secretStorage: storage },
			loadData: vi.fn().mockResolvedValue({
				...encodePodNotesData(structuredClone(DEFAULT_SETTINGS), { libraryId: "library" }),
				savedFeeds: [
					{ title: "B", url: "podnotes-private-feed:B", urlSecretId: droppedFeedId },
				],
				futureFeeds: {
					A: { url: "podnotes-private-feed:A", urlSecretId: ` ${unknownFieldId} ` },
				},
			}),
		});
		vi.spyOn(console, "warn").mockImplementation(() => undefined);

		await plugin.loadSettings();

		expect(saveData).not.toHaveBeenCalled();
		expect(values.get(unknownFieldId)).toBe("https://private.example/a.xml?auth=a");
		expect(values.get(droppedFeedId)).toBe("https://private.example/b.xml?auth=b");
		expect(values.get(orphanId)).toBe("");
	});

	it.each([
		["2.20.0", released2200],
		["2.21.1", released2211],
		["2.24.0", released2240],
	])("loads a %s library with a private feed unchanged", async (_version, released) => {
		const id = "podnotes-feed-url-00000000-0000-4000-8000-000000000211";
		const secretUrl = "http://podnotes.test:41627/private.xml?auth=released";
		const { storage, values } = memorySecretStorage({ [id]: secretUrl });
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData, { dataFileExists: true });
		Object.assign(plugin, {
			app: { ...plugin.app, secretStorage: storage },
			loadData: vi.fn().mockResolvedValue(structuredClone(released)),
		});

		await plugin.loadSettings();
		attachDataFileWriter(plugin);
		plugin.settings.defaultVolume = 0.4;
		await plugin.saveSettingsStrict();

		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData.mock.calls[0][0]).toEqual({
			...savedByThisVersion(released),
			defaultVolume: 0.4,
		});
		expect(values.get(id)).toBe(secretUrl);
		expect(resolveFeedUrl(plugin.settings.savedFeeds["PRIV2 Both"], plugin.feedUrls)).toBe(
			secretUrl,
		);
	});

	it("lends a 2.21.1 library's progress to its episode but not to two that share a title, and a write adds one key", async () => {
		const fromFeed = (title: string, guid: string, sharedTitle?: true): Episode => ({
			title,
			podcastName: "PRIV2 Both",
			guid,
			sharedTitle,
			streamUrl: "",
			url: "",
			description: "",
			content: "",
		});
		const released = {
			...structuredClone(released2211),
			playedEpisodes: {
				...released2211.playedEpisodes,
				"PRIV2 Both::Rerun": {
					title: "Rerun",
					podcastName: "PRIV2 Both",
					time: 180,
					duration: 180,
					finished: true,
				},
			},
		};
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData, { dataFileExists: true });
		Object.assign(plugin, { loadData: vi.fn().mockResolvedValue(structuredClone(released)) });
		const episode = fromFeed("PRIV2 Episode", "priv2-episode");

		await plugin.loadSettings();
		// As onload does: the writer, then the library from the loaded settings.
		plugin.library = undefined as never;
		attachDataFileWriter(plugin);
		onTestFinished(() => plugin.library.dispose());
		const { playedEpisodes } = plugin.library;

		expect(playedEpisodes.get(episode)).toEqual(
			released.playedEpisodes["PRIV2 Both::PRIV2 Episode"],
		);
		expect(playedEpisodes.get(fromFeed("Rerun", "rerun-1", true))).toBeUndefined();
		expect(playedEpisodes.get(fromFeed("Rerun", "rerun-2", true))).toBeUndefined();

		playedEpisodes.setEpisodeTime(episode, 40, 180, false);
		await plugin.flushSaves();

		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData.mock.calls[0][0]).toEqual({
			...savedByThisVersion(released),
			libraryId: "",
			playedEpisodes: {
				...released.playedEpisodes,
				[getProgressKey(episode)]: {
					title: "PRIV2 Episode",
					podcastName: "PRIV2 Both",
					time: 40,
					duration: 180,
					finished: false,
				},
			},
		});
	});

	it("moves a 2.21.1 library's path-secret feed address into SecretStorage once, for each device to set", async () => {
		const rawUrl = "https://priv3.supercast.com/feeds/RELEASED_SENTINEL";
		const released = JSON.parse(
			JSON.stringify(released2211).replaceAll(
				'"podnotes-private-feed:PRIV2%20Both"',
				JSON.stringify(rawUrl),
			),
		);
		delete released.savedFeeds["PRIV2 Both"].urlSecretId;
		const { storage, values } = memorySecretStorage();
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData, { dataFileExists: true });
		Object.assign(plugin, {
			app: { ...plugin.app, secretStorage: storage },
			loadData: vi.fn().mockResolvedValue(released),
		});
		const notice = vi.spyOn(obsidian, "Notice");

		await plugin.loadSettings();

		expect(saveData).toHaveBeenCalledTimes(1);
		const written = saveData.mock.calls[0][0];
		const { urlSecretId } = written.savedFeeds["PRIV2 Both"];
		expect(urlSecretId).toMatch(/^podnotes-feed-url-[0-9a-f-]{36}$/);
		expect(written).toEqual({
			...savedByThisVersion(released2211),
			libraryId: "",
			savedFeeds: { "PRIV2 Both": { ...released2211.savedFeeds["PRIV2 Both"], urlSecretId } },
		});
		expect(values.get(urlSecretId)).toBe(rawUrl);
		expect(notice.mock.calls).toEqual([["Moved private feed URLs out of data.json."]]);

		const restartSave = vi.fn().mockResolvedValue(undefined);
		const restarted = makePlugin(restartSave, { dataFileExists: true });
		Object.assign(restarted, { app: { ...restarted.app, secretStorage: storage } });
		await restarted.saveData(written);
		restartSave.mockClear();
		await restarted.loadSettings();
		expect(restartSave).not.toHaveBeenCalled();
		expect(restarted.settings.savedFeeds["PRIV2 Both"].urlSecretId).toBe(urlSecretId);
		expect(
			resolveFeedUrl(restarted.settings.savedFeeds["PRIV2 Both"], restarted.feedUrls),
		).toBe(rawUrl);

		const otherSave = vi.fn().mockResolvedValue(undefined);
		const other = makePlugin(otherSave, { dataFileExists: true });
		await other.saveData(written);
		otherSave.mockClear();
		await other.loadSettings();
		const feed = other.settings.savedFeeds["PRIV2 Both"];
		expect(needsPrivateFeedAddress(feed, other.feedUrls)).toBe(true);
		setPrivateFeedAddress(feed, rawUrl, other.feedUrls);
		expect(resolveFeedUrl(feed, other.feedUrls)).toBe(rawUrl);
		expect(other.app.secretStorage.getSecret(urlSecretId)).toBe(rawUrl);
		attachDataFileWriter(other);
		other.settings.defaultVolume = 0.4;
		await other.saveSettingsStrict();
		expect(otherSave.mock.calls).toEqual([[{ ...written, defaultVolume: 0.4 }]]);
	});

	it.each(["throws", "drops the write"])(
		"keeps saving with session-only private feeds when storage %s",
		async (failure) => {
			const rawUrl = "https://private.example/feed.xml?auth=SESSION_SENTINEL";
			const pathUrl = "https://show.supercast.com/feeds/SESSION_SENTINEL";
			const { storage } = memorySecretStorage();
			vi.mocked(storage.setSecret).mockImplementation(() => {
				if (failure === "throws") throw new Error("locked");
			});
			const saveData = vi.fn().mockResolvedValue(undefined);
			const plugin = makePlugin(saveData, { dataFileExists: true });
			Object.assign(plugin, { app: { ...plugin.app, secretStorage: storage } });
			const raw = {
				...encodePodNotesData(structuredClone(DEFAULT_SETTINGS)),
				savedFeeds: {
					Private: { title: "Private", url: rawUrl, artworkUrl: "" },
					Supercast: { title: "Supercast", url: pathUrl, artworkUrl: "" },
				},
			};
			await plugin.saveData(raw);
			saveData.mockClear();
			const notice = vi.spyOn(obsidian, "Notice");
			vi.spyOn(console, "error").mockImplementation(() => undefined);

			await plugin.loadSettings();
			attachDataFileWriter(plugin);
			plugin.settings.defaultVolume = 0.4;
			await plugin.saveSettingsStrict();
			plugin.settings.skipForwardLength = 42;
			await plugin.saveSettingsStrict();

			const { Private, Supercast } = plugin.settings.savedFeeds;
			expect(resolveFeedUrl(Private, plugin.feedUrls)).toBe(rawUrl);
			expect(resolveFeedUrl(Supercast, plugin.feedUrls)).toBe(pathUrl);
			const disk = await plugin.loadData();
			expect(disk).toMatchObject({
				defaultVolume: 0.4,
				skipForwardLength: 42,
				savedFeeds: {
					Private: { url: "podnotes-private-feed:Private" },
					Supercast: { url: "podnotes-private-feed:Supercast" },
				},
			});
			for (const [written] of saveData.mock.calls)
				expect(JSON.stringify(written)).not.toContain("SESSION_SENTINEL");
			expect(notice.mock.calls).toEqual([
				["Could not store the private feed address on this device."],
			]);

			const restarted = makePlugin();
			Object.assign(restarted, { app: { ...restarted.app, secretStorage: storage } });
			await restarted.saveData(disk);
			await restarted.loadSettings();
			expect(restarted.settings.savedFeeds).toEqual(plugin.settings.savedFeeds);
			expect(
				resolveFeedUrl(restarted.settings.savedFeeds.Private, restarted.feedUrls),
			).toBeNull();
			expect(
				resolveFeedUrl(restarted.settings.savedFeeds.Supercast, restarted.feedUrls),
			).toBeNull();
		},
	);

	it("moves legacy API keys and private feed URLs out of data.json in one write", async () => {
		const rawUrl = "https://private.example/feed.xml?auth=legacy";
		const { storage, values } = memorySecretStorage();
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData, { dataFileExists: true });
		Object.assign(plugin, {
			app: { ...plugin.app, secretStorage: storage },
			credentials: new CredentialRepository(storage),
			loadData: vi.fn().mockResolvedValue({
				openAIApiKey: "sk-legacy",
				savedFeeds: { Private: { title: "Private", url: rawUrl, artworkUrl: "" } },
				queue: {
					...DEFAULT_SETTINGS.queue,
					episodes: [
						{
							title: "Ep",
							streamUrl: "https://media.example/ep.mp3?sig=media",
							url: rawUrl,
							description: "",
							content: "",
							podcastName: "Private",
							feedUrl: rawUrl,
						},
					],
				},
			}),
		});

		await plugin.loadSettings();

		expect(saveData).toHaveBeenCalledTimes(1);
		const written = saveData.mock.calls[0][0];
		expect(JSON.stringify(written)).not.toContain("auth=legacy");
		const { urlSecretId } = written.savedFeeds.Private;
		expect(written).toMatchObject({
			schemaVersion: 2,
			openAISecretId: "podnotes-openai-api-key",
			savedFeeds: { Private: { url: "podnotes-private-feed:Private" } },
			queue: {
				episodes: [
					{
						streamUrl: "https://media.example/ep.mp3?sig=media",
						url: "podnotes-private-feed:Private",
						feedUrl: "podnotes-private-feed:Private",
					},
				],
			},
		});
		expect(values.get(urlSecretId)).toBe(rawUrl);
		expect(values.get("podnotes-openai-api-key")).toBe("sk-legacy");
	});

	it("saves other changes and a session-only reference when a synced private address cannot be stored", async () => {
		const rawUrl = "https://private.example/feed.xml?auth=synced";
		const values = new Map<string, string>();
		let locked = false;
		const storage = {
			getSecret: vi.fn((id: string) => values.get(id) ?? null),
			setSecret: vi.fn((id: string, value: string) => {
				if (locked) throw new Error("locked");
				values.set(id, value);
			}),
			listSecrets: vi.fn(() => [...values.keys()]),
		} as unknown as SecretStorage;
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData, { dataFileExists: true });
		Object.assign(plugin, { app: { ...plugin.app, secretStorage: storage } });
		await plugin.loadSettings();
		attachDataFileWriter(plugin);
		locked = true;
		const synced = JSON.parse(
			JSON.stringify(encodePodNotesData(structuredClone(DEFAULT_SETTINGS))),
		);
		synced.savedFeeds = { Private: { title: "Private", url: rawUrl, artworkUrl: "" } };
		await plugin.saveData(synced);
		saveData.mockClear();
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		plugin.settings.defaultVolume = 0.4;

		await plugin.saveSettingsStrict();
		expect(await plugin.loadData()).toMatchObject({
			defaultVolume: 0.4,
			savedFeeds: { Private: { url: "podnotes-private-feed:Private" } },
		});
		expect(resolveFeedUrl(plugin.settings.savedFeeds.Private, plugin.feedUrls)).toBe(rawUrl);
		expect(JSON.stringify(saveData.mock.calls)).not.toContain(rawUrl);
	});

	it("names a renamed private feed's episodes by its saved key and leaves its URL nowhere", async () => {
		const id = "podnotes-feed-url-00000000-0000-4000-8000-000000000001";
		const rawUrl = "https://private.example/feed.xml?auth=renamed";
		const { storage } = memorySecretStorage({ [id]: rawUrl });
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData, { dataFileExists: true });
		Object.assign(plugin, {
			app: { ...plugin.app, secretStorage: storage },
			loadData: vi.fn().mockResolvedValue({
				...JSON.parse(
					JSON.stringify(encodePodNotesData(structuredClone(DEFAULT_SETTINGS))),
				),
				savedFeeds: {
					"Saved Key": {
						title: "Channel Title",
						url: "podnotes-private-feed:Saved%20Key",
						urlSecretId: id,
						artworkUrl: "",
					},
				},
			}),
		});
		await plugin.loadSettings();
		attachDataFileWriter(plugin);
		const linked = {
			title: "Linked",
			streamUrl: "https://media.example/linked.mp3?sig=media",
			url: rawUrl,
			description: "",
			content: "",
			podcastName: "Channel Title",
			feedUrl: rawUrl,
		};
		const listed = {
			...linked,
			title: "Listed",
			url: rawUrl.replace("private.example", "PRIVATE.EXAMPLE"),
			feedUrl: "podnotes-private-feed:Saved%20Key",
			description: `Your feed: ${rawUrl}`,
			sourceFeed: rawUrl,
		};
		plugin.settings.currentEpisode = linked;
		plugin.settings.queue = { ...plugin.settings.queue, episodes: [listed] };

		await plugin.saveSettingsStrict();

		const written = saveData.mock.calls.at(-1)?.[0];
		expect(JSON.stringify(written)).not.toContain("auth=renamed");
		expect(written.currentEpisode).toMatchObject({
			url: "podnotes-private-feed:Saved%20Key",
			feedUrl: "podnotes-private-feed:Saved%20Key",
			streamUrl: "https://media.example/linked.mp3?sig=media",
		});
		expect(written.queue.episodes[0]).toMatchObject({
			url: "podnotes-private-feed:Saved%20Key",
			description: "Your feed: podnotes-private-feed:Saved%20Key",
			sourceFeed: "podnotes-private-feed:Saved%20Key",
		});
		expect(plugin.settings.currentEpisode?.feedUrl).toBe(rawUrl);
	});

	it("starts on an empty data.json as on a new install", async () => {
		const plugin = makePlugin(undefined, { dataFileExists: true });
		let text = "";
		Object.assign(plugin, {
			loadData: vi.fn(async () => (text ? JSON.parse(text) : undefined)),
			saveData: vi.fn(async (data: unknown) => {
				text = JSON.stringify(data, undefined, 2);
			}),
		});
		Object.assign(plugin.app.vault.adapter, { read: vi.fn(async () => text) });

		await plugin.loadSettings();
		plugin.settings.defaultVolume = 0.5;
		await plugin.saveSettingsStrict();

		expect(JSON.parse(text)).toMatchObject({ schemaVersion: 2, defaultVolume: 0.5 });
	});

	it("leaves a data.json it cannot read unchanged and refuses every save, even once it becomes readable", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData, { dataFileExists: true });
		const privateFeedUrl = "podnotes-feed-url-00000000-0000-4000-8000-000000000000";
		const { storage, values } = memorySecretStorage({
			[privateFeedUrl]: "https://user:token@example.com/feed.xml",
		});
		Object.assign(plugin, {
			app: { ...plugin.app, secretStorage: storage },
			loadData: vi.fn().mockResolvedValue(undefined),
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		await plugin.loadSettings();
		expect(plugin.settings).toEqual(DEFAULT_SETTINGS);
		const clock = manualClock();
		attachDataFileWriter(plugin, clock);
		const recovered = vi.fn(async () =>
			JSON.parse(JSON.stringify(encodePodNotesData(DEFAULT_SETTINGS))),
		);
		Object.assign(plugin, { loadData: recovered });
		plugin.settings.defaultVolume = 0.5;
		await saveInBackground(plugin);
		clock.advance(10_000);
		clock.runAll();
		await settled();

		await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not read/);
		expect(recovered).not.toHaveBeenCalled();
		expect(clock.pending()).toBe(0);
		expect(saveData).not.toHaveBeenCalled();
		expect(values.get(privateFeedUrl)).toBe("https://user:token@example.com/feed.xml");
	});

	it("starts no write once the window unloads and rejects the queued strict save", async () => {
		const resolvers: Array<() => void> = [];
		const saveData = vi.fn(() => new Promise<void>((resolve) => resolvers.push(resolve)));
		const plugin = makePlugin(saveData);
		const clock = manualClock();
		attachDataFileWriter(plugin, clock);
		const notice = vi.spyOn(obsidian, "Notice");
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		plugin.settings.defaultVolume = 0.5;
		void plugin.saveSettingsStrict();
		await vi.waitFor(() => expect(saveData).toHaveBeenCalledTimes(1));
		plugin.settings.defaultVolume = 0.25;
		const queued = plugin.saveSettingsStrict();
		Object.assign(plugin, { closing: "window-unloading" });
		const late = plugin.saveSettingsStrict();
		resolvers[0]();

		await expect(queued).rejects.toThrow("window unloads");
		await expect(late).rejects.toThrow("window unloads");
		expect(saveData).toHaveBeenCalledTimes(1);
		expect(notice).not.toHaveBeenCalled();
		expect(clock.pending()).toBe(0);
	});

	it("starts no write and shows no failure Notice when unload flushes an edit after Obsidian starts closing", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData);
		const clock = manualClock();
		attachDataFileWriter(plugin, clock);
		const notice = vi.spyOn(obsidian, "Notice");
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		plugin.settings.defaultVolume = 0.5;
		Object.assign(plugin, { closing: "obsidian-closing" });
		await (plugin as unknown as { writer: { unload(): Promise<void> } }).writer.unload();

		expect(plugin.loadData).toHaveBeenCalledTimes(1);
		expect(saveData).not.toHaveBeenCalled();
		expect(notice).not.toHaveBeenCalled();
		expect(clock.pending()).toBe(0);
	});

	it("keeps this device's queue when the synced file's queue had to be repaired", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData);
		const queued = (title: string) => ({
			title,
			podcastName: "Pod",
			streamUrl: `https://example.com/${title}.mp3`,
			url: "",
			description: "",
			content: "",
		});
		plugin.settings.queue.episodes = [queued("A"), queued("B")];
		attachDataFileWriter(plugin);
		const synced = JSON.parse(JSON.stringify(encodePodNotesData(plugin.settings)));
		synced.queue = "not a playlist";
		synced.savedFeeds = {
			Synced: { title: "Synced", url: "https://example.com/s.xml", artworkUrl: "" },
		};
		Object.assign(plugin, { loadData: vi.fn().mockResolvedValue(synced) });

		await plugin.onExternalSettingsChange();

		expect(plugin.settings.queue.episodes.map((episode) => episode.title)).toEqual(["A", "B"]);
		expect(Object.keys(plugin.settings.savedFeeds)).toEqual(["Synced"]);

		plugin.settings.defaultVolume = 0.5;
		await plugin.saveSettingsStrict();
		expect(saveData.mock.lastCall?.[0].queue.episodes).toHaveLength(2);
	});

	it("does not rescan an equal repair just because restoration copied it", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData, { dataFileExists: true });
		const rawUrl = "https://private.example/feed.xml?auth=EQUAL_REPAIR_SENTINEL";
		const initial = JSON.parse(JSON.stringify(encodePodNotesData(plugin.settings)));
		initial.savedFeeds = { Private: { title: "Private", url: rawUrl, artworkUrl: "" } };
		await plugin.saveData(initial);
		await plugin.loadSettings();
		const synced = JSON.parse(JSON.stringify(encodePodNotesData(plugin.settings)));
		synced.savedFeeds.Private.url = rawUrl;
		await plugin.saveData(synced);
		saveData.mockClear();
		const repairs = vi.spyOn(persistenceMerge, "restoreDropped");
		const redactions = vi.spyOn(privateFeedUrls, "redactPrivateFeedAddresses");

		plugin.settings.defaultVolume = 0.4;
		await plugin.saveSettingsStrict();

		expect(
			repairs.mock.results.some(
				(result, index) =>
					result.type === "return" &&
					result.value !== repairs.mock.calls[index][1] &&
					persistenceMerge.jsonValuesEqual(result.value, repairs.mock.calls[index][1]),
			),
		).toBe(true);
		expect(redactions).toHaveBeenCalledTimes(6);
		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData.mock.lastCall?.[0]).toMatchObject({
			defaultVolume: 0.4,
			savedFeeds: { Private: { url: "podnotes-private-feed:Private" } },
		});
		expect(JSON.stringify(saveData.mock.calls)).not.toContain("EQUAL_REPAIR_SENTINEL");
	});

	describe("when a synced private feed arrives with a queue that had to be repaired", () => {
		const rawUrl = "https://private.example/feed.xml?auth=RESTORED_SENTINEL";
		const episode = {
			title: "Ep",
			podcastName: "Pod",
			streamUrl: "https://example.com/ep.mp3",
			url: "",
			content: "",
		};

		async function saveAfterSync(description: string) {
			const saveData = vi.fn().mockResolvedValue(undefined);
			const plugin = makePlugin(saveData, { dataFileExists: true });
			await plugin.loadSettings();
			plugin.settings.queue.episodes = [{ ...episode, description }];
			attachDataFileWriter(plugin);
			const synced = JSON.parse(JSON.stringify(encodePodNotesData(plugin.settings)));
			synced.queue = "not a playlist";
			synced.savedFeeds = { Private: { title: "Private", url: rawUrl, artworkUrl: "" } };
			await plugin.saveData(synced);
			saveData.mockClear();

			plugin.settings.defaultVolume = 0.4;
			await plugin.saveSettingsStrict();
			return saveData;
		}

		it("redacts the address in the entries it keeps from this device", async () => {
			const saveData = await saveAfterSync(`Your feed: ${rawUrl}`);

			const written = saveData.mock.lastCall?.[0];
			expect(written.queue.episodes).toEqual([
				{ ...episode, description: "Your feed: podnotes-private-feed:Private" },
			]);
			expect(written.savedFeeds.Private.url).toBe("podnotes-private-feed:Private");
			expect(JSON.stringify(saveData.mock.calls)).not.toContain("RESTORED_SENTINEL");
		});

		it("keeps the entries unchanged when they quote no private address", async () => {
			const saveData = await saveAfterSync("Public notes");

			const written = saveData.mock.lastCall?.[0];
			expect(written.queue.episodes).toEqual([{ ...episode, description: "Public notes" }]);
			expect(written.savedFeeds.Private.url).toBe("podnotes-private-feed:Private");
			expect(written.defaultVolume).toBe(0.4);
		});
	});

	it("drops a saved feed cache preference at the next save, even one an older device syncs back", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData, { dataFileExists: true });
		const older = {
			...structuredClone(released2211),
			feedCache: { enabled: false, ttlHours: 1 },
		};
		Object.assign(plugin, { loadData: vi.fn().mockResolvedValue(structuredClone(older)) });

		await plugin.loadSettings();
		expect(saveData).not.toHaveBeenCalled();
		attachDataFileWriter(plugin);
		plugin.settings.defaultVolume = 0.4;
		await plugin.saveSettingsStrict();
		expect(saveData.mock.lastCall?.[0]).toEqual({
			...savedByThisVersion(released2211),
			defaultVolume: 0.4,
			libraryId: "",
		});

		Object.assign(plugin, {
			loadData: vi.fn().mockResolvedValue({
				...structuredClone(older),
				defaultVolume: 0.4,
				skipForwardLength: 45,
			}),
		});
		await plugin.onExternalSettingsChange();
		plugin.settings.skipBackwardLength = 20;
		await plugin.saveSettingsStrict();

		expect(saveData.mock.lastCall?.[0]).toEqual({
			...savedByThisVersion(released2211),
			defaultVolume: 0.4,
			skipForwardLength: 45,
			skipBackwardLength: 20,
			libraryId: "",
		});
	});

	it("takes progress another device made even when the synced file had to repair another record", async () => {
		const plugin = makePlugin(vi.fn().mockResolvedValue(undefined));
		const progress = (title: string, time: number) => ({
			title,
			podcastName: "Pod",
			time,
			duration: 3600,
			finished: false,
		});
		plugin.settings.playedEpisodes = {
			"Pod::A": progress("A", 10),
			"Pod::B": progress("B", 20),
		};
		attachDataFileWriter(plugin);
		const synced = JSON.parse(JSON.stringify(encodePodNotesData(plugin.settings)));
		synced.playedEpisodes["Pod::A"].time = 99;
		synced.playedEpisodes["Pod::B"].time = -5;
		Object.assign(plugin, { loadData: vi.fn().mockResolvedValue(synced) });

		await plugin.onExternalSettingsChange();

		expect(plugin.settings.playedEpisodes["Pod::A"].time).toBe(99);
	});

	describe("while the selected episode is restored at 600 s", () => {
		function restored() {
			const plugin = makePlugin(vi.fn().mockResolvedValue(undefined));
			plugin.settings.currentEpisode = {
				title: "A",
				streamUrl: "https://pod.example.com/a.mp3",
				url: "",
				description: "",
				content: "",
				podcastName: "Pod",
			};
			plugin.settings.playedEpisodes = {
				"Pod::A": {
					title: "A",
					podcastName: "Pod",
					time: 600,
					duration: 3600,
					finished: false,
				},
			};
			plugin.library.load(plugin.settings);
			attachDataFileWriter(plugin);
			const doc = new FakeDocument();
			plugin.player = new PlayerController(doc.asPlayerDocument(), plugin);
			plugin.player.restore(plugin.settings.currentEpisode);
			const synced = JSON.parse(JSON.stringify(encodePodNotesData(plugin.settings)));
			Object.assign(plugin, { loadData: vi.fn().mockResolvedValue(synced) });
			return { plugin, doc, synced };
		}

		it("shows the progress a sync brings, without loading it", async () => {
			const { plugin, doc, synced } = restored();
			synced.playedEpisodes["Pod::A"].time = 2400;

			await plugin.onExternalSettingsChange();

			expect(get(plugin.player.state)).toMatchObject({
				status: "restored",
				episode: { title: "A" },
				currentTime: 2400,
			});
			expect(doc.media.src).toBe("");
			plugin.player.dispose();
		});

		it("keeps a position the user moved when a sync changes something else", async () => {
			const { plugin, doc, synced } = restored();
			plugin.player.seek(900);
			synced.hidePlayedEpisodes = !plugin.settings.hidePlayedEpisodes;

			await plugin.onExternalSettingsChange();
			expect(plugin.settings.hidePlayedEpisodes).toBe(synced.hidePlayedEpisodes);
			expect(get(plugin.player.state).currentTime).toBe(900);
			plugin.player.resume();
			doc.media.duration = 3600;
			doc.media.emit("loadedmetadata");

			expect(doc.media.currentTime).toBe(900);
			plugin.player.dispose();
		});
	});

	describe("while the loaded episode is paused at 17 s", () => {
		async function paused() {
			const plugin = makePlugin();
			const episode = {
				title: "A",
				streamUrl: "https://pod.example.com/a.mp3",
				url: "",
				description: "",
				content: "",
				podcastName: "Pod",
			};
			let disk: unknown = JSON.parse(JSON.stringify(encodePodNotesData(plugin.settings)));
			Object.assign(plugin, {
				loadData: vi.fn(async () => structuredClone(disk)),
				saveData: vi.fn(async (next: unknown) => {
					disk = JSON.parse(JSON.stringify(next));
				}),
			});
			Object.assign(plugin.app.vault.adapter, {
				read: vi.fn(async () => dataFileText(disk)),
			});
			plugin.library = undefined as never;
			attachDataFileWriter(plugin);
			onTestFinished(() => plugin.library.dispose());
			const doc = new FakeDocument();
			plugin.player = new PlayerController(doc.asPlayerDocument(), plugin);
			onTestFinished(() => plugin.player.dispose());
			plugin.player.play(episode);
			doc.media.duration = 3600;
			doc.media.emit("loadedmetadata");
			doc.media.currentTime = 17;
			plugin.player.pause();
			await plugin.flushSaves();
			const saved = () =>
				(disk as { playedEpisodes: Record<string, { time: number; finished: boolean }> })
					.playedEpisodes["Pod::A"];
			expect(saved()).toMatchObject({ time: 17, finished: false });
			return {
				plugin,
				doc,
				saved,
				sync: async (time: number) => {
					saved().time = time;
					await plugin.onExternalSettingsChange();
				},
			};
		}

		it("shows the progress a sync brings and keeps it in data.json through a save", async () => {
			const { plugin, doc, saved, sync } = await paused();

			await sync(45);
			plugin.player.save();
			await plugin.flushSaves();

			expect(saved()).toMatchObject({ time: 45, finished: false });
			expect(get(plugin.player.state)).toMatchObject({ status: "paused", currentTime: 45 });
			expect(doc.media.currentTime).toBe(45);
		});

		it("saves a seek made after the sync", async () => {
			const { plugin, doc, saved, sync } = await paused();

			await sync(45);
			plugin.player.seek(25);
			plugin.player.save();
			await plugin.flushSaves();

			expect(saved()).toMatchObject({ time: 25, finished: false });
			expect(doc.media.currentTime).toBe(25);
		});

		it("saves a seek from the browser's own controls made after the sync", async () => {
			const { plugin, doc, saved, sync } = await paused();

			await sync(45);
			doc.media.currentTime = 42;
			for (const type of ["seeking", "timeupdate", "seeked"]) doc.media.emit(type);
			plugin.player.save();
			await plugin.flushSaves();

			expect(saved()).toMatchObject({ time: 42, finished: false });
			expect(get(plugin.player.state)).toMatchObject({ status: "paused", currentTime: 42 });
		});
	});

	describe("once a data.json it could not read at startup becomes readable", () => {
		async function startUnreadable(saveData: (data: unknown) => Promise<void>) {
			const plugin = makePlugin(saveData, { dataFileExists: true });
			Object.assign(plugin, { loadData: vi.fn().mockResolvedValue(undefined) });
			vi.spyOn(console, "error").mockImplementation(() => undefined);
			vi.spyOn(console, "warn").mockImplementation(() => undefined);
			await plugin.loadSettings();
			attachDataFileWriter(plugin);
			const readable = JSON.parse(JSON.stringify(encodePodNotesData(DEFAULT_SETTINGS)));
			readable.savedFeeds = {
				Recovered: { title: "Recovered", url: "https://example.com/r.xml", artworkUrl: "" },
			};
			return { plugin, readable };
		}

		it("takes it and saves again", async () => {
			const saveData = vi.fn().mockResolvedValue(undefined);
			const { plugin, readable } = await startUnreadable(saveData);
			Object.assign(plugin, { loadData: vi.fn().mockResolvedValue(readable) });

			await plugin.onExternalSettingsChange();
			await plugin.saveSettingsStrict();

			expect(Object.keys(plugin.settings.savedFeeds)).toEqual(["Recovered"]);
		});

		it("keeps refusing saves when reading it would drop a record", async () => {
			const saveData = vi.fn().mockResolvedValue(undefined);
			const { plugin, readable } = await startUnreadable(saveData);
			readable.queue.episodes = [{ title: 388, description: 1, content: 2 }];
			Object.assign(plugin, { loadData: vi.fn().mockResolvedValue(readable) });

			await plugin.onExternalSettingsChange();

			await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not read/);
			expect(saveData).not.toHaveBeenCalled();
			expect(plugin.settings.savedFeeds).toEqual({});
		});
	});

	it("never saves over a data.json an older version synced in, so its API keys survive", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData);
		const { storage, values } = memorySecretStorage();
		const older = {
			...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			schemaVersion: 1,
			openAIApiKey: "sk-test-older-device",
			diarizationApiKey: "dg-test-older-device",
		};
		Object.assign(plugin, {
			app: { ...plugin.app, secretStorage: storage },
			loadData: vi.fn().mockResolvedValue(older),
		});
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const clock = manualClock();
		attachDataFileWriter(plugin, clock);

		await plugin.onExternalSettingsChange();
		plugin.settings.defaultVolume = 0.5;
		await saveInBackground(plugin);

		await expect(plugin.saveSettingsStrict()).rejects.toThrow(/older version/);
		expect(clock.pending()).toBe(0);
		expect(saveData).not.toHaveBeenCalled();
		expect(values.size).toBe(0);
	});

	it("saves an unrelated edit when a synced queue entry's podcast name is not text", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData);
		const queued = {
			title: "A",
			podcastName: "Pod",
			streamUrl: "https://example.com/a.mp3",
			url: "",
			description: "",
			content: "",
		};
		plugin.settings.queue.episodes = [queued];
		attachDataFileWriter(plugin);
		const synced = JSON.parse(JSON.stringify(encodePodNotesData(plugin.settings)));
		synced.queue.episodes = [{ ...queued, podcastName: 388 }];
		Object.assign(plugin, { loadData: vi.fn().mockResolvedValue(synced) });

		await plugin.onExternalSettingsChange();
		plugin.settings.defaultVolume = 0.5;
		await plugin.saveSettingsStrict();

		expect(saveData.mock.lastCall?.[0].defaultVolume).toBe(0.5);
	});

	it("rebuilds Local Files from the download entry the merge kept", async () => {
		const download = (streamUrl: string, filePath: string, size: number) => ({
			title: "Ep",
			podcastName: "Pod",
			streamUrl,
			url: "",
			description: "",
			content: "",
			filePath,
			size,
		});
		const plugin = makePlugin();
		plugin.settings.downloadedEpisodes = { Pod: [download("U", "P0", 1)] };
		plugin.settings.localFiles.episodes = [download("U", "P0", 1)];
		plugin.library.load(plugin.settings);
		attachDataFileWriter(plugin);
		try {
			// Another device replaced the download; its Local Files entry did not follow.
			const synced = JSON.parse(JSON.stringify(encodePodNotesData(plugin.settings)));
			synced.downloadedEpisodes = { Pod: [download("V", "P2", 3)] };
			Object.assign(plugin, { loadData: vi.fn().mockResolvedValue(synced) });

			await plugin.onExternalSettingsChange();

			expect(plugin.settings.localFiles.episodes).toEqual([download("V", "P2", 3)]);
		} finally {
			plugin.library.dispose();
		}
	});

	it("keeps fields this version does not know on Local Files when a synced download arrives", async () => {
		const plugin = makePlugin();
		try {
			const download = {
				title: "Ep",
				podcastName: "Pod",
				streamUrl: "https://example.com/ep.mp3",
				url: "",
				description: "",
				content: "",
				filePath: "Podcasts/Ep.mp3",
				size: 1,
			};
			const synced = JSON.parse(JSON.stringify(encodePodNotesData(plugin.settings)));
			synced.downloadedEpisodes = { Pod: [download] };
			synced.localFiles = { ...synced.localFiles, episodes: [download], futureField: "kept" };
			Object.assign(plugin, { loadData: vi.fn().mockResolvedValue(synced) });

			await plugin.onExternalSettingsChange();

			expect(plugin.settings.localFiles).toMatchObject({ futureField: "kept" });
			expect(plugin.settings.localFiles.episodes).toHaveLength(1);
		} finally {
			plugin.library.dispose();
		}
	});

	it("starts no migration write once the window unloads", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData);
		Object.assign(plugin, {
			loadData: vi.fn().mockResolvedValue({ defaultVolume: 0.4 }),
			closing: "window-unloading",
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(plugin.loadSettings()).rejects.toThrow("window unloads");
		expect(saveData).not.toHaveBeenCalled();
	});

	it("does not rewrite data that is already schema v2", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData);
		Object.assign(plugin, {
			loadData: vi.fn().mockResolvedValue({ schemaVersion: 2, defaultVolume: 0.4 }),
		});

		await plugin.loadSettings();

		expect(plugin.settings.defaultVolume).toBe(0.4);
		expect(saveData).not.toHaveBeenCalled();
	});

	it("scrubs retired plaintext fields from schema v2 without importing them", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const { storage, values } = memorySecretStorage();
		const plugin = makePlugin(saveData);
		Object.assign(plugin, {
			app: { ...plugin.app, secretStorage: storage },
			credentials: new CredentialRepository(storage),
			loadData: vi.fn().mockResolvedValue({
				schemaVersion: 2,
				openAIApiKey: "must-not-import",
				defaultVolume: 0.4,
			}),
		});

		await plugin.loadSettings();

		expect(values.size).toBe(0);
		expect(plugin.settings.openAISecretId).toBe("");
		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData.mock.calls[0][0]).toEqual(
			expect.objectContaining({ schemaVersion: 2, defaultVolume: 0.4 }),
		);
		expect(saveData.mock.calls[0][0]).not.toHaveProperty("openAIApiKey");
	});

	it("fails closed if a v2 retired-field scrub cannot be persisted", async () => {
		const plugin = makePlugin(vi.fn().mockRejectedValue(new Error("disk full")));
		Object.assign(plugin, {
			loadData: vi
				.fn()
				.mockResolvedValue({ schemaVersion: 2, openAIApiKey: "must-stay-unread" }),
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(plugin.loadSettings()).rejects.toThrow("disk full");
		expect(plugin.settings).toEqual(DEFAULT_SETTINGS);
	});

	it("fails closed when another writer replaces a migration's write", async () => {
		const plugin = makePlugin();
		const write = plugin.saveData.bind(plugin);
		const external = encodePodNotesData(structuredClone(DEFAULT_SETTINGS));
		external.savedFeeds = {
			Synced: { title: "Synced", url: "https://example.com/synced.xml", artworkUrl: "" },
		};
		Object.assign(plugin, {
			loadData: vi
				.fn()
				.mockResolvedValue({ schemaVersion: 2, openAIApiKey: "must-stay-unread" }),
			saveData: () => write(external),
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(plugin.loadSettings()).rejects.toThrow(/could not write/);
		expect(plugin.settings).toEqual(DEFAULT_SETTINGS);
	});

	it("shows one Notice per failed-write streak and recovers silently", async () => {
		const notice = vi.spyOn(obsidian, "Notice");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const plugin = makePlugin();
		const writes = plugin.saveData.bind(plugin);
		Object.assign(plugin, { saveData: vi.fn().mockResolvedValue(undefined) });
		plugin.settings.skipBackwardLength = 16;

		await saveInBackground(plugin);
		await saveInBackground(plugin);
		expect(notice.mock.calls).toEqual([["PodNotes could not save your changes."]]);

		Object.assign(plugin, { saveData: writes });
		await saveInBackground(plugin);
		expect(await plugin.loadData()).toMatchObject({ skipBackwardLength: 16 });
		expect(notice).toHaveBeenCalledTimes(1);

		Object.assign(plugin, { saveData: vi.fn().mockResolvedValue(undefined) });
		plugin.settings.skipBackwardLength = 17;
		await saveInBackground(plugin);
		expect(notice.mock.calls).toEqual([
			["PodNotes could not save your changes."],
			["PodNotes could not save your changes."],
		]);
	});

	describe("while data.json cannot be read for a while", () => {
		const refusal =
			"PodNotes could not read .obsidian/plugins/podnotes/data.json, so it leaves the file unchanged. It tries again automatically and saves your changes once the file can be read.";

		function setup() {
			const file = { readable: true, writable: true };
			const plugin = makePlugin(
				async () => {
					if (!file.writable) throw new Error("ENOSPC: no space left on device");
				},
				{ dataFileExists: true },
			);
			const loadData = plugin.loadData.bind(plugin);
			const { adapter } = plugin.app.vault;
			const read = adapter.read.bind(adapter);
			Object.assign(plugin, {
				// Obsidian's loadData resolves undefined for a file it cannot read.
				loadData: async () => (file.readable ? loadData() : undefined),
			});
			Object.assign(adapter, {
				read: async (path: string) => {
					if (!file.readable) throw new Error("EACCES: permission denied");
					return read(path);
				},
			});
			const clock = manualClock();
			attachDataFileWriter(plugin, clock);
			const notice = vi.spyOn(obsidian, "Notice");
			vi.spyOn(console, "error").mockImplementation(() => undefined);
			const retry = async () => {
				clock.advance(10_000);
				clock.runAll();
				await settled();
			};
			return { plugin, file, clock, notice, retry };
		}

		it("saves an edit whose save could not read the file once it reads again", async () => {
			const { plugin, file, clock, notice, retry } = setup();
			file.readable = false;
			plugin.settings.skipForwardLength = 25;
			await saveInBackground(plugin);
			expect(notice.mock.calls).toEqual([[refusal, 0]]);

			file.readable = true;
			await retry();
			expect(await plugin.loadData()).toMatchObject({ skipForwardLength: 25 });
			expect(clock.pending()).toBe(0);

			plugin.settings.skipBackwardLength = 16;
			await saveInBackground(plugin);
			expect(await plugin.loadData()).toMatchObject({ skipBackwardLength: 16 });
			expect(notice).toHaveBeenCalledTimes(1);
			expect(clock.delays).toEqual([10_000]);
		});

		it("keeps retrying after the edits it could not save were undone, and saves an edit made once it reads again", async () => {
			const { plugin, file, clock, notice, retry } = setup();
			const hide = vi.spyOn(Notice.prototype, "hide");
			file.readable = false;
			plugin.settings.skipForwardLength = 25;
			await saveInBackground(plugin);
			plugin.settings.skipForwardLength = 15;
			await saveInBackground(plugin);
			await retry();
			expect(clock.pending()).toBe(1);

			file.readable = true;
			plugin.settings.skipBackwardLength = 33;
			await saveInBackground(plugin);
			await saveInBackground(plugin);
			const armed = { pending: clock.pending(), delays: [...clock.delays] };
			await retry();

			expect(await plugin.loadData()).toMatchObject({
				skipForwardLength: 15,
				skipBackwardLength: 33,
			});
			expect(armed).toEqual({ pending: 1, delays: [10_000, 10_000] });
			expect(notice.mock.calls).toEqual([[refusal, 0]]);
			expect(hide).toHaveBeenCalledTimes(1);
			expect(clock.pending()).toBe(0);
		});

		it("warns once per streak while writes and then reads fail, and saves every edit once both work", async () => {
			const { plugin, file, clock, notice, retry } = setup();
			file.writable = false;
			plugin.settings.skipBackwardLength = 29;
			await saveInBackground(plugin);

			file.readable = false;
			await retry();
			plugin.settings.skipForwardLength = 25;
			await saveInBackground(plugin);
			await retry();
			file.readable = true;
			await retry();
			expect(notice.mock.calls).toEqual([
				["PodNotes could not save your changes."],
				[refusal, 0],
			]);

			file.writable = true;
			await retry();
			expect(await plugin.loadData()).toMatchObject({
				skipBackwardLength: 29,
				skipForwardLength: 25,
			});
			expect(notice).toHaveBeenCalledTimes(2);
			expect(clock.delays).toEqual([10_000, 10_000, 10_000, 10_000]);
			expect(clock.pending()).toBe(0);
		});
	});

	it("treats a save Obsidian reported but did not write as failed, even at the same size", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData);
		const reportedOnly = vi.fn().mockResolvedValue(undefined);
		const writes = plugin.saveData.bind(plugin);
		// Obsidian's saveData resolves even when its write fails.
		Object.assign(plugin, { saveData: reportedOnly });
		plugin.settings.skipBackwardLength = 16;

		await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not write/);

		Object.assign(plugin, { saveData: writes });
		plugin.settings.defaultPlaybackRate = 1.5;
		await plugin.saveSettingsStrict();
		expect(saveData.mock.lastCall?.[0]).toMatchObject({
			skipBackwardLength: 16,
			defaultPlaybackRate: 1.5,
		});
	});

	it.each([
		["could not be read", () => Promise.reject(new Error("EBUSY: resource busy"))],
		["is not JSON", async () => '{"schemaVersion": 2, "savedFeeds": {"Other device'],
		[
			"had to be repaired",
			async () =>
				dataFileText({
					...encodePodNotesData(structuredClone(DEFAULT_SETTINGS)),
					savedFeeds: {
						Synced: {
							title: "Synced",
							url: "https://example.com/s.xml",
							artworkUrl: "",
						},
					},
					defaultVolume: "loud",
				}),
		],
		["is from a newer PodNotes", async () => dataFileText({ schemaVersion: 3 })],
	])("fails a save whose file %s right after the write", async (_, readBack) => {
		const notice = vi.spyOn(obsidian, "Notice");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const plugin = makePlugin();
		vi.mocked(plugin.app.vault.adapter.read).mockImplementation(readBack);
		plugin.settings.skipForwardLength = 25;

		await saveInBackground(plugin);
		await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not write/);

		expect(notice.mock.calls).toEqual([["PodNotes could not save your changes."]]);
		expect(plugin.settings.savedFeeds).toEqual({});
	});

	describe("when a write is cut short, as on a full disk", () => {
		function cutShortOnce(keptBytes = 100) {
			const plugin = makePlugin();
			const synced = JSON.parse(JSON.stringify(encodePodNotesData(plugin.settings)));
			synced.savedFeeds = {
				Synced: { title: "Synced", url: "https://example.com/s.xml", artworkUrl: "" },
			};
			const disk = { text: JSON.stringify(synced, undefined, 2), full: true, denied: false };
			Object.assign(plugin, {
				// Obsidian's loadData resolves undefined for a file it cannot read or parse.
				loadData: vi.fn(async () => {
					try {
						if (disk.denied) throw new Error("EACCES: permission denied");
						return JSON.parse(disk.text);
					} catch {
						return undefined;
					}
				}),
				saveData: vi.fn(async (data: unknown) => {
					const text = JSON.stringify(data, undefined, 2);
					disk.text = disk.full ? text.slice(0, keptBytes) : text;
					disk.full = false;
				}),
			});
			Object.assign(plugin.app.vault.adapter, {
				exists: vi.fn().mockResolvedValue(true),
				read: vi.fn(async () => {
					if (disk.denied) throw new Error("EACCES: permission denied");
					return disk.text;
				}),
			});
			return { plugin, disk };
		}

		it("never writes over the file it cut short, even to finish its own write", async () => {
			const { plugin, disk } = cutShortOnce();
			plugin.settings.defaultVolume = 0.5;
			await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not write/);
			const cutShort = disk.text;

			plugin.settings.defaultVolume = 0.25;
			await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not read/);

			expect(disk.text).toBe(cutShort);
		});

		it("writes a file the failed write left empty again, with the feed another device added", async () => {
			const { plugin, disk } = cutShortOnce(0);
			plugin.settings.defaultVolume = 0.5;
			await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not write/);
			expect(disk.text).toBe("");

			plugin.settings.defaultVolume = 0.25;
			await plugin.saveSettingsStrict();

			expect(JSON.parse(disk.text)).toMatchObject({
				schemaVersion: 2,
				defaultVolume: 0.25,
				savedFeeds: { Synced: { title: "Synced" } },
			});
			expect(Object.keys(plugin.settings.savedFeeds)).toEqual(["Synced"]);
		});

		it("saves again once a file it could not read is replaced by an empty one", async () => {
			const { plugin, disk } = cutShortOnce();
			disk.full = false;
			disk.text = '{"schemaVersion": 2, "savedFeeds": {"Other device';
			await plugin.onExternalSettingsChange();
			await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not read/);

			disk.text = "";
			await plugin.onExternalSettingsChange();
			plugin.settings.defaultVolume = 0.25;
			await plugin.saveSettingsStrict();

			expect(JSON.parse(disk.text)).toMatchObject({ schemaVersion: 2, defaultVolume: 0.25 });
		});

		it("stops saving with a Notice while reading the file fails, and saves again once it reads", async () => {
			const { plugin, disk } = cutShortOnce();
			disk.full = false;
			disk.denied = true;
			const before = disk.text;
			await plugin.onExternalSettingsChange();
			plugin.settings.defaultVolume = 0.25;
			await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not read/);
			expect(disk.text).toBe(before);

			disk.denied = false;
			await plugin.onExternalSettingsChange();
			await plugin.saveSettingsStrict();

			expect(JSON.parse(disk.text)).toMatchObject({ defaultVolume: 0.25 });
		});

		it("never writes over a file another writer left unreadable", async () => {
			const { plugin, disk } = cutShortOnce();
			disk.full = false;
			disk.text = '{"schemaVersion": 2, "savedFeeds": {"Other device';

			plugin.settings.defaultVolume = 0.25;
			await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not read/);

			expect(disk.text).toBe('{"schemaVersion": 2, "savedFeeds": {"Other device');
		});

		it("stops saving while the file cannot be read, and saves again once it can", async () => {
			const { plugin, disk } = cutShortOnce();
			const readable = disk.text;
			disk.full = false;
			disk.text = '{"schemaVersion": 2, "savedFeeds": {"Other device';
			plugin.settings.defaultVolume = 0.25;
			await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not read/);
			await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not read/);
			const hideNotice = vi.spyOn(Notice.prototype, "hide");

			disk.text = readable;
			await plugin.onExternalSettingsChange();
			expect(hideNotice).toHaveBeenCalled();
			await plugin.saveSettingsStrict();
			expect(JSON.parse(disk.text)).toMatchObject({
				defaultVolume: 0.25,
				savedFeeds: { Synced: { title: "Synced" } },
			});
		});

		it("never writes over a file a newer PodNotes wrote since", async () => {
			const { plugin, disk } = cutShortOnce();
			plugin.settings.defaultVolume = 0.5;
			await expect(plugin.saveSettingsStrict()).rejects.toThrow(/could not write/);
			disk.text = JSON.stringify({ schemaVersion: 3 });

			await expect(plugin.saveSettingsStrict()).rejects.toThrow(/newer version/);

			expect(disk.text).toBe(JSON.stringify({ schemaVersion: 3 }));
		});
	});

	it("rejects a strict caller when saveData fails", async () => {
		const failure = new Error("disk full");
		const plugin = makePlugin(vi.fn().mockRejectedValue(failure));
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		plugin.settings.defaultVolume = 0.5;

		await expect(plugin.saveSettingsStrict()).rejects.toBe(failure);
	});

	it("keeps best-effort saves nonrejecting while logging disk failure", async () => {
		const failure = new Error("disk full");
		const plugin = makePlugin(vi.fn().mockRejectedValue(failure));
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
		plugin.settings.defaultVolume = 0.5;

		await expect(plugin.saveSettings()).resolves.toBeUndefined();
		await expect(plugin.flushSaves()).resolves.toBeUndefined();
		expect(consoleError).toHaveBeenCalledWith("PodNotes: failed to save settings", failure);
	});

	it("keeps later callers pending until their newer snapshot is durable", async () => {
		const resolvers: Array<() => void> = [];
		const writes: unknown[] = [];
		const plugin = makePlugin(
			vi.fn((data: unknown) => {
				writes.push(data);
				return new Promise<void>((resolve) => resolvers.push(resolve));
			}),
		);

		plugin.settings.defaultVolume = 0.5;
		const first = plugin.saveSettingsStrict();
		await vi.waitFor(() => expect(writes).toHaveLength(1));
		plugin.settings.defaultVolume = 0.25;
		const second = plugin.saveSettingsStrict();
		let secondResolved = false;
		void second.then(() => {
			secondResolved = true;
		});

		resolvers[0]();
		await first;
		await vi.waitFor(() => expect(writes).toHaveLength(2));
		expect(secondResolved).toBe(false);
		expect(writes[1]).toEqual(expect.objectContaining({ defaultVolume: 0.25 }));

		resolvers[1]();
		await second;
		expect(secondResolved).toBe(true);
	});
});

describe("a device that started before sync delivered its data.json", () => {
	const feed = (title: string) => ({
		title,
		url: `https://example.com/${title}.xml`,
		artworkUrl: "",
	});
	const library = JSON.parse(
		JSON.stringify(
			encodePodNotesData({
				...structuredClone(DEFAULT_SETTINGS),
				savedFeeds: { "Library Feed": feed("Library Feed") },
				playedEpisodes: {
					"Library Feed::Episode": {
						title: "Episode",
						podcastName: "Library Feed",
						time: 1234,
						duration: 3600,
						finished: false,
					},
				},
				playlists: {
					"Road Trip": {
						icon: "list",
						name: "Road Trip",
						shouldEpisodeRemoveAfterPlay: false,
						shouldRepeat: false,
						episodes: [],
					},
				},
				defaultPlaybackRate: 1.5,
			}),
		),
	);

	async function startDevice(data?: unknown) {
		let disk = structuredClone(data);
		const plugin = makePlugin();
		const saveData = vi.fn(async (next: unknown) => {
			disk = JSON.parse(JSON.stringify(next));
		});
		Object.assign(plugin, { loadData: vi.fn(async () => structuredClone(disk)), saveData });
		Object.assign(plugin.app.vault.adapter, {
			exists: vi.fn(async () => disk !== undefined),
			read: vi.fn(async () => dataFileText(disk)),
		});
		await plugin.loadSettings();
		attachDataFileWriter(plugin);
		return {
			plugin,
			file: () => structuredClone(disk),
			writes: () => saveData.mock.calls.length,
			receive: async (file: unknown) => {
				disk = structuredClone(file);
				await plugin.onExternalSettingsChange();
				await plugin.flushSaves();
			},
		};
	}

	function expectBothLibraries(...devices: Array<{ plugin: PodNotes }>) {
		for (const { plugin } of devices) {
			expect(Object.keys(plugin.settings.savedFeeds).sort()).toEqual([
				"Library Feed",
				"New Device Feed",
			]);
			expect(plugin.settings.playedEpisodes["Library Feed::Episode"]?.time).toBe(1234);
			expect(Object.keys(plugin.settings.playlists)).toEqual(["Road Trip"]);
			expect(plugin.settings.defaultPlaybackRate).toBe(1.5);
		}
	}

	it("keeps both libraries when the new device's file reaches the library first", async () => {
		const established = await startDevice(library);
		const newDevice = await startDevice();
		newDevice.plugin.settings.savedFeeds = { "New Device Feed": feed("New Device Feed") };
		await newDevice.plugin.saveSettingsStrict();

		await established.receive(newDevice.file());
		await newDevice.receive(established.file());

		expectBothLibraries(established, newDevice);
		expect(newDevice.plugin.settings).toEqual(established.plugin.settings);
	});

	it("keeps both libraries when the library reaches the new device first", async () => {
		const established = await startDevice(library);
		const newDevice = await startDevice();
		newDevice.plugin.settings.savedFeeds = { "New Device Feed": feed("New Device Feed") };
		await newDevice.plugin.saveSettingsStrict();

		await newDevice.receive(established.file());
		await established.receive(newDevice.file());

		expectBothLibraries(established, newDevice);
		expect(newDevice.plugin.settings).toEqual(established.plugin.settings);
	});

	it("keeps the library when the file a new device wrote at install reaches it", async () => {
		const established = await startDevice(library);
		const newDevice = await startDevice();

		await established.receive(newDevice.file());
		await newDevice.receive(established.file());

		for (const { plugin } of [established, newDevice]) {
			expect(Object.keys(plugin.settings.savedFeeds)).toEqual(["Library Feed"]);
			expect(plugin.settings.playedEpisodes["Library Feed::Episode"]?.time).toBe(1234);
			expect(plugin.settings.defaultPlaybackRate).toBe(1.5);
		}
	});

	it("still takes a podcast removed on another device of the same library", async () => {
		const established = await startDevice(library);
		const newDevice = await startDevice();
		await newDevice.receive(established.file());

		delete newDevice.plugin.settings.savedFeeds["Library Feed"];
		await newDevice.plugin.saveSettingsStrict();
		await established.receive(newDevice.file());

		expect(established.plugin.settings.savedFeeds).toEqual({});
	});

	it("settles on one file when the two devices take each other's files at once", async () => {
		const queued = (title: string) => ({
			title,
			podcastName: "Pod",
			streamUrl: `https://example.com/${title}.mp3`,
			url: "",
			description: "",
			content: "",
		});
		const established = await startDevice(library);
		established.plugin.settings.queue.episodes = [queued("Library Episode")];
		await established.plugin.saveSettingsStrict();
		const newDevice = await startDevice();
		newDevice.plugin.settings.savedFeeds = { "New Device Feed": feed("New Device Feed") };
		newDevice.plugin.settings.queue.episodes = [queued("New Device Episode")];
		await newDevice.plugin.saveSettingsStrict();

		const [libraryFile, newDeviceFile] = [established.file(), newDevice.file()];
		await established.receive(newDeviceFile);
		await newDevice.receive(libraryFile);
		const writes = [established.writes(), newDevice.writes()];
		await newDevice.receive(established.file());

		expectBothLibraries(established, newDevice);
		expect(newDevice.plugin.settings).toEqual(established.plugin.settings);
		expect([established.writes(), newDevice.writes()]).toEqual(writes);
	});

	it("keeps the new device's podcast when Obsidian Sync key-merges the files on the library's device", async () => {
		const established = await startDevice(library);
		established.plugin.settings.defaultVolume = 0.5;
		await established.plugin.saveSettingsStrict();
		const newDevice = await startDevice();
		newDevice.plugin.settings.savedFeeds = { "New Device Feed": feed("New Device Feed") };
		await newDevice.plugin.saveSettingsStrict();

		const keyMerged = { ...(newDevice.file() as object), ...(established.file() as object) };
		await newDevice.receive(keyMerged);
		await established.receive(keyMerged);
		await established.receive(newDevice.file());
		await newDevice.receive(established.file());

		expectBothLibraries(established, newDevice);
		expect(newDevice.plugin.settings).toEqual(established.plugin.settings);
	});

	it("keeps the library when a device that could not read its file at start finds it emptied, then synced", async () => {
		const established = await startDevice(library);
		const device = makePlugin();
		let text = '{"schemaVersion": 2, "savedFeeds": {"Library Fe';
		Object.assign(device, {
			loadData: vi.fn(async () => (text.endsWith("}") ? JSON.parse(text) : undefined)),
			saveData: vi.fn(async (next: unknown) => {
				text = dataFileText(next);
			}),
		});
		Object.assign(device.app.vault.adapter, {
			exists: vi.fn(async () => text !== ""),
			read: vi.fn(async () => text),
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		await device.loadSettings();
		attachDataFileWriter(device);

		text = "";
		await device.onExternalSettingsChange();
		device.settings.defaultVolume = 0.5;
		await expect(device.saveSettingsStrict()).rejects.toThrow(/could not read/);
		expect(text).toBe("");

		text = dataFileText(established.file());
		await device.onExternalSettingsChange();
		device.settings.defaultVolume = 0.5;
		await device.saveSettingsStrict();
		await established.receive(JSON.parse(text));

		expect(Object.keys(established.plugin.settings.savedFeeds)).toEqual(["Library Feed"]);
		expect(established.plugin.settings.defaultVolume).toBe(0.5);
	});
});

describe("the auto-queue preference", () => {
	it("has one writer, which tells the views and saves it once", async () => {
		const saveData = vi.fn().mockResolvedValue(undefined);
		const plugin = makePlugin(saveData);
		const seen: boolean[] = [];
		let initial = true;
		const stop = plugin.library.settings.subscribe(({ autoQueue }) => {
			if (!initial) seen.push(autoQueue);
			initial = false;
		});

		plugin.setAutoQueue(false);
		plugin.setAutoQueue(false);
		await settled();
		stop();

		expect(seen).toEqual([false]);
		expect(
			saveData.mock.calls.map(([data]) => (data as { autoQueue: boolean }).autoQueue),
		).toEqual([false]);
	});
});

describe("the device notes and links are written for", () => {
	it("names each saved private feed's address here by its placeholder, and finds the registered local copies", () => {
		const plugin = makePlugin();
		const feedUrls = new FeedUrlRepository(memorySecretStorage().storage);
		const address = "https://patron.example.com/feed.xml?auth=DEVICE_SENTINEL";
		plugin.feedUrls = feedUrls;
		plugin.library.savedFeeds.set({
			Paid: {
				title: "Paid",
				url: privateFeedUrls.privateFeedPlaceholder("Paid"),
				urlSecretId: feedUrls.store(address),
				artworkUrl: "",
			},
		});
		const kept: Episode = {
			title: "Kept",
			podcastName: "Paid",
			streamUrl: "https://patron.example.com/kept.mp3",
			url: "",
			description: "",
			content: "",
		};
		plugin.library.downloadedEpisodes.addEpisode(kept, "Paid/Kept.mp3", 1);

		const device = plugin.device();

		expect([...device.privateAddresses]).toEqual([
			[address, privateFeedUrls.privateFeedPlaceholder("Paid")],
		]);
		expect(device.downloaded(kept)?.filePath).toBe("Paid/Kept.mp3");
	});
});
