import type { ObsidianClient } from "obsidian-e2e";
import { describe, expect, onTestFinished, test } from "vitest";
import { createPodNotesE2EHarness, type PodNotesData } from "./harness";
import {
	closeSettings,
	leaveField,
	openPodNotesSettings,
	settingValue,
	showLibrary,
	showList,
	showPodNotes,
} from "./journey/actions";
import { pubDate, startFixtureServer, type FixtureFeed } from "./journey/fixtures";
import { accessibleName, click, typeInto } from "./journey/input";
import { feedCacheHolds, seedLibrary } from "./journey/library";
import { PLAYER_VIEW, ui } from "./journey/targets";
import { eventually, waitUntilShown } from "./journey/wait";
import { jsLiteral, RELOAD_OPTIONS } from "./runtime";

const getContext = createPodNotesE2EHarness("settings-tab");

const FEED: FixtureFeed = {
	title: "Settings Cache Feed",
	slug: "settings-cache",
	artwork: false,
	episodes: [{ title: "Cached Episode", seconds: 6, pubDate: pubDate(1), guid: "cached" }],
};

async function searchResults(
	obsidian: ObsidianClient,
	query: string,
	previous: readonly string[],
): Promise<string[]> {
	await typeInto(obsidian, ui.settingsSearch, query, { replace: true });
	const read = () =>
		obsidian.dev.evalJson<string[]>(`(() => {
			const group = [...document.querySelectorAll(".modal.mod-settings .setting-search-result-group")].find(
				(candidate) => candidate.querySelector(".setting-search-result-tab-label")?.textContent === "PodNotes",
			);
			return [...(group?.querySelectorAll(".setting-search-result-item .vertical-tab-nav-item-title") ?? [])].map(
				(item) => item.textContent,
			);
		})()`);
	let last: string[] = [];
	await obsidian.waitFor(
		async () =>
			(last = await read()).length > 0 && JSON.stringify(last) !== JSON.stringify(previous),
		{ timeoutMs: 5_000, intervalMs: 100, message: `Settings search results for ${query}` },
	);
	return last;
}

async function listedNow(obsidian: ObsidianClient): Promise<string[]> {
	return await obsidian.dev.evalJson<string[]>(
		`[...document.querySelectorAll(".modal.mod-settings .setting-search-result-item .vertical-tab-nav-item-title")].map((item) => item.textContent)`,
	);
}

type Field = Readonly<{ row: string; name: string; from?: string }>;

/**
 * The settings field or API key button that has focus, as a screen reader reads it: its row's
 * name, and the name Chromium computes for it and where from. Undefined when focus is on
 * anything else, such as an Import button.
 */
async function focusedField(obsidian: ObsidianClient): Promise<Field | undefined> {
	const named = await accessibleName(
		obsidian,
		`document.activeElement.matches(".modal.mod-settings .setting-item-control :is(input, select, textarea, [tabindex='0'], button[aria-labelledby])") ? document.activeElement : null`,
	);
	if (named === undefined) return undefined;
	const row = await obsidian.dev.evalJson<string>(
		'document.activeElement.closest(".setting-item").querySelector(".setting-item-name").textContent',
	);
	return { row, ...named };
}

describe("PodNotes settings tab", () => {
	test("names each field by its row's name where the keyboard takes focus", async () => {
		const { obsidian } = getContext();
		await openPodNotesSettings(obsidian);
		onTestFinished(() => closeSettings(obsidian));
		await click(obsidian, ui.settingControl("Skip back (s)", "input"));
		const fields: Field[] = [];
		for (let presses = 0; presses < 60 && fields.at(-1)?.row !== "Export settings"; presses++) {
			if (presses > 0) await leaveField(obsidian);
			const field = await focusedField(obsidian);
			if (field) fields.push(field);
		}

		expect(fields.map(({ row }) => row)).toEqual([
			"Skip back (s)",
			"Skip forward (s)",
			"Default speed",
			"Queue episodes I switch away from",
			"Previous track",
			"Next track",
			"Timestamp template",
			"Timestamp offset (s)",
			"Episode note path",
			"Episode note template",
			"Podcast note path",
			"Podcast note template",
			"Transcription provider",
			"ElevenLabs API key",
			"Model",
			"Speaker labels",
			"Speaker label format",
			"Transcript paragraph length",
			"Transcript path",
			"Transcript template",
			"Download path",
			"Export OPML",
			"Latest episodes per podcast",
			"Include API keys",
			"Export settings",
		]);
		// A focused toggle's label would also take the name of the checkbox inside it. An API
		// key's button keeps its own words, Link... or Change, before its row's name.
		expect(
			fields.filter(({ row, name, from }) => name !== row || from !== "aria-labelledby"),
		).toEqual(
			["ElevenLabs API key"].map((row) => ({
				row,
				name: expect.stringMatching(new RegExp(`^(Link\\.\\.\\.|Change) ${row}$`)),
				from: "aria-labelledby",
			})),
		);
	});

	test("search finds a row of each section by name, and none of the removed rows", async () => {
		const { obsidian } = getContext();
		await openPodNotesSettings(obsidian);
		onTestFinished(() => closeSettings(obsidian));
		expect(
			await obsidian.dev.evalJson<string[]>(
				`[...document.querySelectorAll(".modal.mod-settings .setting-item-heading .setting-item-name")].map(element => element.textContent.trim())`,
			),
		).toEqual([
			"Playback",
			"Headset and lock screen",
			"Notes",
			"Transcripts",
			"Downloads",
			"Library",
			"Import and export",
		]);

		const found: Record<string, string[]> = {};
		let previous: string[] = [];
		for (const query of [
			"Skip back",
			"headset",
			"Timestamp template",
			"Transcription provider",
			"Download path",
			"OPML",
			"Include API keys",
		]) {
			previous = found[query] = await searchResults(obsidian, query, previous);
		}
		expect(found).toMatchObject({
			"Skip back": expect.arrayContaining(["Skip back (s)"]),
			headset: expect.arrayContaining(["Previous track", "Next track"]),
			"Timestamp template": expect.arrayContaining(["Timestamp template"]),
			"Transcription provider": expect.arrayContaining(["Transcription provider"]),
			"Download path": expect.arrayContaining(["Download path"]),
			OPML: expect.arrayContaining(["Import OPML", "Export OPML"]),
			"Include API keys": expect.arrayContaining(["Include API keys"]),
		});

		const removed = [
			"Default volume",
			"Cache podcast feeds",
			"Cache duration",
			"Clear cached feeds",
			"Speaker diarization",
			"Diarization provider",
		];
		for (const name of removed) {
			await typeInto(obsidian, ui.settingsSearch, name, { replace: true });
			await obsidian.sleep(800);
			expect(await listedNow(obsidian), name).not.toContain(name);
		}
	});

	test("the queue toggle follows the Queue page menu while Settings is open", async () => {
		const context = getContext();
		const { obsidian, plugin } = context;
		const server = await startFixtureServer([FEED]);
		onTestFinished(() => server.stop());
		await seedLibrary(context, server, { subscriptions: [FEED] });
		await showPodNotes(obsidian);
		await showList(obsidian, "Queue");
		await openPodNotesSettings(obsidian);
		onTestFinished(() => closeSettings(obsidian));
		expect(await settingValue(obsidian, "Queue episodes I switch away from")).toBe(true);

		// Settings covers the view, so its menu button is clicked the way a popout user reaches it.
		await obsidian.dev.evalJson(
			`document.querySelector(${jsLiteral(`${PLAYER_VIEW} button[aria-label="Queue options"]`)}).click(), true`,
		);
		await click(obsidian, ui.menuItem("Queue episodes I switch away from"));

		expect(
			await eventually(
				obsidian,
				() => settingValue(obsidian, "Queue episodes I switch away from"),
				false,
			),
		).toBe(false);
		await plugin.waitForData<PodNotesData>((data) => data.autoQueue === false, {
			timeoutMs: 5_000,
			intervalMs: 100,
		});
	});

	test("feeds are cached even when caching was saved as off, and the next save drops that", async () => {
		const context = getContext();
		const { obsidian, plugin } = context;
		const server = await startFixtureServer([FEED]);
		onTestFinished(() => server.stop());
		await seedLibrary(context, server, { subscriptions: [FEED] });
		await plugin.updateDataAndReload<PodNotesData & { feedCache?: unknown }>((data) => {
			data.feedCache = { enabled: false, ttlHours: 1 };
		}, RELOAD_OPTIONS);
		expect(await plugin.data<{ feedCache?: unknown }>().read()).toMatchObject({
			feedCache: { enabled: false, ttlHours: 1 },
		});

		await showPodNotes(obsidian);
		await showLibrary(obsidian);
		await click(obsidian, ui.podcastCard(FEED.title));
		await waitUntilShown(obsidian, ui.episode("Cached Episode"));
		await obsidian.waitFor(() => feedCacheHolds(obsidian, "Cached Episode"), {
			timeoutMs: 10_000,
			intervalMs: 200,
			message: "the feed in the cache",
		});

		await openPodNotesSettings(obsidian);
		onTestFinished(() => closeSettings(obsidian));
		await typeInto(obsidian, ui.settingControl("Skip back (s)", "input"), "20", {
			replace: true,
		});
		await leaveField(obsidian);
		const saved = await plugin.waitForData<PodNotesData & { feedCache?: unknown }>(
			(data) => data.skipBackwardLength === 20,
			{ timeoutMs: 5_000, intervalMs: 100 },
		);
		expect(saved).not.toHaveProperty("feedCache");
	});
});
