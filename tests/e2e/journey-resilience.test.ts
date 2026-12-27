import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import type { ObsidianClient } from "obsidian-e2e";
import { describe, expect, onTestFinished, test } from "vitest";
import { createPodNotesE2EHarness } from "./harness";
import {
	closePodNotes,
	closeSettings,
	dismissNotice,
	openPodNotesSettings,
	reloadObsidian,
	restartObsidian,
	runCommand,
	setMobileEmulation,
	setOffline,
	showAddPodcast,
	showLibrary,
	showList,
	showPodNotes,
} from "./journey/actions";
import { click, pressKey, typeInto } from "./journey/input";
import { ui } from "./journey/targets";
import {
	eventually,
	feedsLoading,
	holdsFor,
	isDisabled,
	isShown,
	listedEpisodes,
	listedEpisodesWithHeadings,
	notices,
	shownText,
	waitUntilShown,
} from "./journey/wait";
import {
	deepgramRequests,
	elevenLabsRequests,
	type FixtureEpisode,
	type FixtureFeed,
	type FixtureServer,
	installDeepgramTripwire,
	installElevenLabsStub,
	installItunesStub,
	installOpenAIStub,
	installOpenRouterStub,
	itunesSearchTerms,
	openRouterCatalogReads,
	openRouterRequests,
	pubDate,
	removeDeepgramTripwire,
	removeElevenLabsStub,
	removeItunesStub,
	removeOpenAIStub,
	removeOpenRouterStub,
	SERVER_SPEECH,
	startFixtureServer,
	transcriptionUploads,
} from "./journey/fixtures";
import {
	ageFeedCache,
	clearFeedCache,
	feedCacheHolds,
	observePlayback,
	playerLeafCount,
	readLibrary,
	readVaultText,
	seedLibrary,
	storedEpisode,
	waitForLibrary,
	waitForPlayback,
	writeVaultFile,
} from "./journey/library";
import { jsLiteral, PLUGIN_ID, readVaultBytes, RELOAD_OPTIONS } from "./runtime";

const getContext = createPodNotesE2EHarness("journey-resilience");
const isolatedInstance = Boolean(process.env.OBSIDIAN_E2E_OBSIDIAN_HOME);

function keyPaths(value: unknown, prefix = ""): string[] {
	if (typeof value !== "object" || value === null) return [];
	return Object.entries(value).flatMap(([key, child]) => {
		const keyPath = Array.isArray(value) ? `${prefix}[]` : `${prefix}.${key}`;
		return [keyPath, ...keyPaths(child, keyPath)];
	});
}

async function serve(...feeds: FixtureFeed[]): Promise<FixtureServer> {
	const server = await startFixtureServer(feeds);
	onTestFinished(() => server.stop());
	return server;
}

/** The longest main-thread stall, sampled every 10 ms, from now until `heartbeatStop`. */
const heartbeatStart = `(() => {
	const beat = { last: performance.now(), max: 0 };
	beat.timer = setInterval(() => {
		const now = performance.now();
		beat.max = Math.max(beat.max, now - beat.last);
		beat.last = now;
	}, 10);
	window.__podnotesJourneyBeat = beat;
	return true;
})()`;
const heartbeatStop =
	"(clearInterval(window.__podnotesJourneyBeat.timer), window.__podnotesJourneyBeat.max)";

/**
 * Runs "Transcribe current episode", which opens the new note in Live Preview,
 * and measures the longest main-thread stall from the command until 5 s after
 * the note shows.
 */
async function transcribeAndTimeOpen(
	obsidian: ObsidianClient,
	notePath: string,
): Promise<{ state: unknown; stallMs: number; text: string; viewport: string }> {
	expect(
		await obsidian.dev.evalJson(
			'[app.vault.getConfig("defaultViewMode"), app.vault.getConfig("livePreview")]',
		),
	).toEqual(["source", true]);
	await obsidian.dev.evalJson(heartbeatStart);
	onTestFinished(() =>
		obsidian.dev.evalJson(
			"clearInterval(window.__podnotesJourneyBeat?.timer), delete window.__podnotesJourneyBeat",
		),
	);
	await runCommand(obsidian, `${PLUGIN_ID}:podnotes-transcribe`);
	return await obsidian.dev.evalJsonAsync(
		`(async () => {
			const shows = (leaf) => leaf.view.file?.path === ${jsLiteral(notePath)};
			const deadline = Date.now() + 30000;
			while (!app.workspace.getLeavesOfType("markdown").some(shows)) {
				if (Date.now() > deadline) throw new Error("Transcribe did not open the note.");
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			await new Promise((resolve) => setTimeout(resolve, 5000));
			const stallMs = ${heartbeatStop};
			const leaf = app.workspace.getLeavesOfType("markdown").find(shows);
			return {
				state: leaf.view.getState(),
				stallMs,
				text: await app.vault.read(leaf.view.file),
				viewport: innerWidth + "x" + innerHeight,
			};
		})()`,
		{ timeoutMs: 120_000 },
	);
}

/**
 * Closes the note and opens it again in a new Live Preview tab, as a user who
 * comes back to it does, and measures the longest stall until 5 s after the
 * open. Leaves the note as the active tab in the saved layout.
 */
async function reopenAndTimeOpen(obsidian: ObsidianClient, notePath: string): Promise<number> {
	return await obsidian.dev.evalJsonAsync<number>(
		`(async () => {
			const file = app.vault.getAbstractFileByPath(${jsLiteral(notePath)});
			for (const leaf of app.workspace.getLeavesOfType("markdown")) leaf.detach();
			await new Promise((resolve) => setTimeout(resolve, 500));
			${heartbeatStart};
			const leaf = app.workspace.getLeaf(true);
			await leaf.openFile(file, { active: true, state: { mode: "source", source: false } });
			await new Promise((resolve) => setTimeout(resolve, 5000));
			const stallMs = ${heartbeatStop};
			await app.workspace.saveLayout();
			return stallMs;
		})()`,
		{ timeoutMs: 120_000 },
	);
}

/** Reloads Obsidian, then reads the restored active tab and the longest task since the reload. */
async function reloadAndReadActiveTab(
	obsidian: ObsidianClient,
): Promise<{ file?: string; state: unknown; longestTaskMs: number; viewport: string }> {
	await reloadObsidian(obsidian);
	return await obsidian.dev.evalJsonAsync(`(async () => {
		const tasks = await new Promise((resolve) => {
			const observer = new PerformanceObserver((list) => {
				observer.disconnect();
				resolve(list.getEntries());
			});
			observer.observe({ type: "longtask", buffered: true });
			setTimeout(() => resolve([]), 500);
		});
		const view = app.workspace.activeLeaf?.view;
		return {
			file: view?.file?.path,
			state: view?.getState?.(),
			longestTaskMs: Math.max(0, ...tasks.map((task) => task.duration)),
			viewport: innerWidth + "x" + innerHeight,
		};
	})()`);
}

describe("resilience journeys", () => {
	test("J-EDGE-12: a data.json replaced by sync keeps both the remote and the local change (#357)", async () => {
		const context = getContext();
		const { obsidian, plugin } = context;
		const local: FixtureFeed = {
			title: "Journey Local Feed",
			slug: "local",
			artwork: true,
			episodes: [],
		};
		const remote: FixtureFeed = {
			title: "Journey Remote Feed",
			slug: "remote",
			artwork: true,
			episodes: [],
		};
		const server = await serve(local, remote);
		await seedLibrary(context, server, { subscriptions: [local] });
		await obsidian.dev.evalJson(`(() => {
			window.__podnotesJourneyRaw = { seen: [], ref: app.vault.on("raw", (path) => window.__podnotesJourneyRaw.seen.push(path)) };
			return true;
		})()`);
		onTestFinished(() =>
			obsidian.dev.evalJson(
				"window.__podnotesJourneyRaw && app.vault.offref(window.__podnotesJourneyRaw.ref), delete window.__podnotesJourneyRaw, true",
			),
		);
		onTestFinished(() => closeSettings(obsidian));

		const dataPath = await plugin.dataPath();
		const synced = await plugin.data<Record<string, any>>().read();
		synced.savedFeeds["Journey Remote Feed"] = {
			title: "Journey Remote Feed",
			url: server.feedUrl(remote),
			artworkUrl: server.artworkUrl(remote),
		};
		const staged = path.join(path.dirname(dataPath), ".data.json.sync");
		await fs.writeFile(staged, JSON.stringify(synced, null, 2));
		await fs.rename(staged, dataPath);
		await obsidian.waitFor(
			() =>
				obsidian.dev.evalJson<boolean>(
					`window.__podnotesJourneyRaw.seen.some((path) => path.endsWith("plugins/${PLUGIN_ID}/data.json"))`,
				),
			{
				timeoutMs: 10_000,
				intervalMs: 100,
				message: "Obsidian to notice the replaced data.json",
			},
		);
		await obsidian.waitFor(
			() =>
				obsidian.dev.evalJson<boolean>(
					`Boolean(app.plugins.plugins.${PLUGIN_ID}.settings.savedFeeds["Journey Remote Feed"])`,
				),
			{ timeoutMs: 10_000, message: "the remote feed to reach the live settings" },
		);

		await openPodNotesSettings(obsidian);
		await typeInto(obsidian, ui.settingControl("Skip back (s)", "input"), "42", {
			replace: true,
		});
		await pressKey(obsidian, "Tab");
		const saved = await waitForLibrary(
			plugin,
			(library) => library.skipBackwardSeconds === 42,
			"the local setting change saved",
		);
		expect(saved.subscriptions.map((entry) => entry.title).sort()).toEqual([
			"Journey Local Feed",
			"Journey Remote Feed",
		]);
	});

	test.runIf(isolatedInstance)(
		"J-EDGE-03 download preserves playback (#389); offline after a restart: cached episodes browse, the downloaded episode plays, an unloaded podcast fails cleanly",
		async () => {
			const context = getContext();
			const { obsidian, plugin } = context;
			const keeper: FixtureEpisode = {
				title: "Offline Keeper",
				seconds: 20,
				pubDate: pubDate(0),
			};
			const extra: FixtureEpisode = {
				title: "Offline Extra",
				seconds: 20,
				pubDate: pubDate(1),
			};
			const show: FixtureFeed = {
				title: "Journey Offline",
				slug: "offline",
				artwork: true,
				episodes: [keeper, extra],
			};
			const server = await serve(show);
			await seedLibrary(context, server, { subscriptions: [show] });

			await showPodNotes(obsidian);
			await click(obsidian, ui.podcastCard("Journey Offline"));
			await obsidian.waitFor(async () => (await listedEpisodes(obsidian)).length === 2, {
				timeoutMs: 15_000,
				message: "the podcast's episodes while online",
			});
			await click(obsidian, ui.episode("Offline Keeper"));
			const streaming = await waitForPlayback(
				obsidian,
				(playback) =>
					playback.episode?.title === "Offline Keeper" &&
					playback.playing &&
					playback.media !== null &&
					!playback.media.paused &&
					playback.media.seconds > 0,
				"the episode streaming",
			);
			expect(streaming.media?.src).toBe(server.mediaUrl(show, keeper));
			await runCommand(obsidian, `${PLUGIN_ID}:download-playing-episode`);
			const downloaded = (
				await waitForLibrary(
					plugin,
					(library) =>
						library.downloads.some((entry) => entry.title === "Offline Keeper"),
					"the download registered",
				)
			).downloads.find((entry) => entry.title === "Offline Keeper");
			const registered = await observePlayback(obsidian);
			const registeredMedia = registered.media;
			if (!registeredMedia) throw new Error("The downloaded episode lost its media element");
			const continued = await waitForPlayback(
				obsidian,
				(playback) =>
					playback.playing &&
					playback.media !== null &&
					!playback.media.paused &&
					playback.media.seconds > registeredMedia.seconds + 1,
				"the stream advancing after its download completed",
			);
			expect(registeredMedia.seconds).toBeGreaterThanOrEqual(streaming.seconds);
			expect(registeredMedia.src).toBe(streaming.media?.src);
			expect(continued.media?.src).toBe(streaming.media?.src);
			await click(obsidian, ui.playbackToggle);
			await waitForPlayback(obsidian, (playback) => !playback.playing, "paused");
			expect(downloaded?.podcast).toBe("Journey Offline");
			expect(
				(await readVaultBytes(obsidian, downloaded?.filePath ?? "")).equals(
					server.audio(show, keeper),
				),
			).toBe(true);

			const loopbackFeed = new URL(server.feedUrl(show));
			loopbackFeed.hostname = "127.0.0.1";
			expect((await fetch(loopbackFeed)).status).toBe(200);
			await server.stop();
			await expect(fetch(loopbackFeed)).rejects.toThrow();

			const dataPath = await plugin.dataPath();
			await restartObsidian(obsidian, async () => {
				// Edited by this process while Obsidian is gone.
				const data = JSON.parse(await fs.readFile(dataPath, "utf8"));
				data.savedFeeds["Journey Never Loaded"] = {
					title: "Journey Never Loaded",
					url: server.feedUrl({ ...show, slug: "never-loaded" }),
					artworkUrl: server.artworkUrl(show),
				};
				await plugin.data().write(data);
			});

			await showPodNotes(obsidian);
			await showLibrary(obsidian);
			await click(obsidian, ui.podcastCard("Journey Offline"));
			await obsidian.waitFor(
				async () =>
					(await listedEpisodes(obsidian)).includes("Offline Keeper") &&
					!(await feedsLoading(obsidian)) &&
					!(await isShown(obsidian, ui.episodeLoading)),
				{
					timeoutMs: 15_000,
					message: "the downloaded episode listed offline after loading settles",
				},
			);
			await showList(obsidian, "Latest episodes");
			await obsidian.waitFor(
				async () =>
					(await listedEpisodes(obsidian)).length === 2 &&
					(await isShown(obsidian, ui.pageTitle("Latest episodes"))) &&
					!(await feedsLoading(obsidian)) &&
					!(await isShown(obsidian, ui.episodeLoading)),
				{
					timeoutMs: 15_000,
					message: "cached Latest Episodes offline after loading settles",
				},
			);
			expect(await listedEpisodes(obsidian)).toEqual(["Offline Keeper", "Offline Extra"]);

			// The restored current episode's row opens the player, where play resumes it.
			await click(obsidian, ui.episode("Offline Keeper"));
			await waitUntilShown(obsidian, ui.fullPlayer);
			await click(obsidian, ui.playbackToggle);
			const playing = await waitForPlayback(
				obsidian,
				(playback) =>
					playback.episode?.title === "Offline Keeper" &&
					playback.playing &&
					playback.seconds > 0,
				"the downloaded episode playing offline",
			);
			const advanced = await waitForPlayback(
				obsidian,
				(playback) => playback.seconds > playing.seconds + 1,
				"the downloaded episode's media advancing",
			);
			expect(advanced.media?.src).toBeTruthy();
			expect(advanced.media?.src.startsWith("http")).toBe(false);

			await showLibrary(obsidian);
			await click(obsidian, ui.podcastCard("Journey Never Loaded"));
			await waitUntilShown(obsidian, ui.feedError);
			expect(await shownText(obsidian)).toContain("Feed didn't load");
			expect(await isShown(obsidian, ui.feedErrorAction("Retry"))).toBe(true);
			expect(await isShown(obsidian, ui.episodeLoading)).toBe(false);
			expect(await isShown(obsidian, ui.noEpisodes)).toBe(true);
		},
		120_000,
	);

	test("J-OFF-01 offline, lists put what plays first, a downloaded episode plays from its file, one that needs a connection plays nothing, search sends nothing, and a failed feed shows no failure; online again, that episode plays and search finds shows", async () => {
		const context = getContext();
		const { obsidian, plugin, sandbox } = context;
		const streamed: FixtureEpisode = {
			title: "Offline Streamed",
			seconds: 6,
			pubDate: pubDate(0),
		};
		const saved: FixtureEpisode = { title: "Offline Saved", seconds: 6, pubDate: pubDate(1) };
		const kept: FixtureEpisode = { title: "Offline Kept", seconds: 6, pubDate: pubDate(2) };
		const later: FixtureEpisode = { title: "Offline Later", seconds: 6, pubDate: pubDate(3) };
		const show: FixtureFeed = {
			title: "Journey Offline",
			slug: "offline",
			artwork: true,
			episodes: [streamed, saved, kept, later],
		};
		const elsewhere: FixtureFeed = {
			title: "Journey Not Followed",
			slug: "not-followed",
			artwork: false,
			episodes: [{ title: "Not Followed One", seconds: 6, pubDate: pubDate(0) }],
		};
		const server = await serve(show, elsewhere);
		await seedLibrary(context, server, {
			subscriptions: [show],
			current: storedEpisode(server, show, saved),
			queue: [storedEpisode(server, show, later)],
		});
		const filePath = (episode: FixtureEpisode) =>
			sandbox.path(`Downloads/Journey Offline/${episode.title}.wav`);
		for (const episode of [saved, kept])
			await writeVaultFile(obsidian, filePath(episode), server.audio(show, episode));
		await plugin.updateDataAndReload<Record<string, any>>((data) => {
			data.downloadedEpisodes = {
				[show.title]: [saved, kept].map((episode) => ({
					...storedEpisode(server, show, episode),
					filePath: filePath(episode),
					size: server.audio(show, episode).length,
				})),
			};
		}, RELOAD_OPTIONS);
		await installItunesStub(obsidian, [
			{
				collectionName: elsewhere.title,
				feedUrl: server.feedUrl(elsewhere),
				artworkUrl100: server.artworkUrl(elsewhere),
				collectionId: "4244",
			},
		]);
		onTestFinished(() => removeItunesStub(obsidian));
		const everyEpisode = [streamed.title, saved.title, kept.title, later.title];
		const grouped = [
			"Available offline",
			saved.title,
			kept.title,
			"Needs a connection",
			streamed.title,
			later.title,
		];

		await showPodNotes(obsidian);
		await showList(obsidian, "Latest episodes");
		expect(
			await eventually(obsidian, () => listedEpisodesWithHeadings(obsidian), everyEpisode),
		).toEqual(everyEpisode);
		await obsidian.waitFor(() => feedCacheHolds(obsidian, later.title), {
			timeoutMs: 10_000,
			message: "the feed cached online",
		});
		const recover = server.failFeed(show);
		onTestFinished(recover);
		await ageFeedCache(obsidian, 7 * 60 * 60 * 1000);
		await plugin.reload(RELOAD_OPTIONS);
		await showPodNotes(obsidian);
		await showLibrary(obsidian);
		await waitUntilShown(obsidian, ui.failedPodcastCard(show.title));

		const reconnect = server.disconnect();
		onTestFinished(reconnect);
		await setOffline(obsidian, true);
		onTestFinished(() => setOffline(obsidian, false));
		await waitUntilShown(obsidian, ui.offlineStrip);
		const badged = () => isShown(obsidian, ui.failedPodcastCard(show.title));
		expect(await eventually(obsidian, badged, false)).toBe(false);
		expect(await isShown(obsidian, ui.podcastCard(show.title))).toBe(true);
		await showList(obsidian, "Latest episodes");
		expect(
			await eventually(obsidian, () => listedEpisodesWithHeadings(obsidian), grouped),
		).toEqual(grouped);
		expect(await isDisabled(obsidian, ui.headAction("Refresh all feeds"))).toBe(true);
		await showLibrary(obsidian);
		await click(obsidian, ui.podcastCard(show.title));
		await waitUntilShown(obsidian, ui.episode(streamed.title));
		expect(await isShown(obsidian, ui.feedError)).toBe(false);
		expect(await isDisabled(obsidian, ui.refreshEpisodes)).toBe(true);
		expect(await listedEpisodesWithHeadings(obsidian)).toEqual(grouped);

		await click(obsidian, ui.episode(streamed.title));
		await obsidian.waitFor(async () => (await notices(obsidian)).includes("Not downloaded"), {
			timeoutMs: 5_000,
			message: "the Not downloaded Notice",
		});
		const refused = await observePlayback(obsidian);
		expect(refused.episode).toEqual({ podcast: show.title, title: saved.title });
		expect(refused.playing).toBe(false);
		expect(await isShown(obsidian, ui.fullPlayer)).toBe(false);
		expect((await readLibrary(plugin)).queue).toEqual([later.title]);
		await dismissNotice(obsidian, "Not downloaded");

		await click(obsidian, ui.episode(kept.title));
		const fromFile = await waitForPlayback(
			obsidian,
			(playback) =>
				playback.episode?.title === kept.title && playback.playing && playback.seconds > 0,
			`${kept.title} playing offline`,
		);
		expect(decodeURIComponent(fromFile.media?.src ?? "")).toContain(filePath(kept));
		await click(obsidian, ui.playbackToggle);
		await waitForPlayback(obsidian, (playback) => !playback.playing, "paused");

		const beforeSearch = server.requests().length;
		await showAddPodcast(obsidian);
		await typeInto(obsidian, ui.podcastSearch, "Journey");
		await obsidian.waitFor(
			async () => (await shownText(obsidian)).includes("Search needs a connection"),
			{ timeoutMs: 5_000, message: "search saying it needs a connection" },
		);
		await typeInto(obsidian, ui.podcastSearch, server.feedUrl(elsewhere), { replace: true });
		expect(
			await holdsFor(obsidian, async () => server.requests().slice(beforeSearch), []),
		).toEqual([]);
		expect(await shownText(obsidian)).toContain("Search needs a connection");
		expect(await itunesSearchTerms(obsidian)).toEqual([]);

		recover();
		reconnect();
		await setOffline(obsidian, false);
		await obsidian.waitFor(async () => !(await isShown(obsidian, ui.offlineStrip)), {
			timeoutMs: 5_000,
			message: "the Offline strip gone",
		});
		await showLibrary(obsidian);
		await obsidian.waitFor(
			async () =>
				!(await feedsLoading(obsidian)) &&
				(await isShown(obsidian, ui.podcastCard(show.title))) &&
				!(await badged()),
			{ timeoutMs: 15_000, message: "the failed feed loaded once online" },
		);
		await click(obsidian, ui.podcastCard(show.title));
		expect(
			await eventually(obsidian, () => listedEpisodesWithHeadings(obsidian), everyEpisode),
		).toEqual(everyEpisode);
		expect(await isShown(obsidian, ui.feedError)).toBe(false);
		expect(await isDisabled(obsidian, ui.refreshEpisodes)).toBe(false);
		await click(obsidian, ui.episode(streamed.title));
		const streaming = await waitForPlayback(
			obsidian,
			(playback) =>
				playback.episode?.title === streamed.title &&
				playback.playing &&
				playback.seconds > 0,
			`${streamed.title} playing once online`,
		);
		expect(streaming.media?.src).toBe(server.mediaUrl(show, streamed));
		await click(obsidian, ui.playbackToggle);
		await waitForPlayback(obsidian, (playback) => !playback.playing, "paused");

		await showAddPodcast(obsidian);
		await typeInto(obsidian, ui.podcastSearch, elsewhere.title, { replace: true });
		await waitUntilShown(obsidian, ui.addPodcast(elsewhere.title));
		expect(await itunesSearchTerms(obsidian)).toEqual([elsewhere.title]);
		await showList(obsidian, "Latest episodes");
		expect(await listedEpisodesWithHeadings(obsidian)).toEqual(everyEpisode);
	}, 120_000);

	test("J-TR-02 transcribing the current episode writes its transcript note from the real audio", async () => {
		const context = getContext();
		const { obsidian, sandbox } = context;
		const spoken: FixtureEpisode = { title: "Spoken Episode", seconds: 4, pubDate: pubDate(0) };
		const show: FixtureFeed = {
			title: "Journey Transcribe",
			slug: "transcribe",
			artwork: true,
			episodes: [spoken],
		};
		const server = await serve(show);
		const secretId = "podnotes-openai-api-key-424242";
		const previousSecret = await obsidian.dev.evalJson<string | null>(
			`app.secretStorage.getSecret(${jsLiteral(secretId)})`,
		);
		onTestFinished(() =>
			obsidian.dev.evalJson(
				previousSecret === null
					? `app.secretStorage.deleteSecret(${jsLiteral(secretId)}), true`
					: `app.secretStorage.setSecret(${jsLiteral(secretId)}, ${jsLiteral(previousSecret)}), true`,
			),
		);
		await obsidian.dev.evalJson(
			`app.secretStorage.setSecret(${jsLiteral(secretId)}, "sk-journey-test"), true`,
		);
		await seedLibrary(context, server, {
			subscriptions: [show],
			current: storedEpisode(server, show, spoken),
			transcription: { provider: "openai", secretId },
		});
		await installOpenAIStub(
			obsidian,
			"Journey transcript opens here. It closes with a second sentence.",
		);
		onTestFinished(() => removeOpenAIStub(obsidian));

		await runCommand(obsidian, `${PLUGIN_ID}:podnotes-transcribe`);
		await sandbox.waitForExists("Transcripts/Journey Transcribe/Spoken Episode.md", {
			timeoutMs: 30_000,
		});
		const transcript = await readVaultText(
			obsidian,
			sandbox.path("Transcripts/Journey Transcribe/Spoken Episode.md"),
		);
		expect(transcript).toMatch(
			/^# Spoken Episode\n\nPodcast: Journey Transcribe\nDate: .+\n\nJourney transcript opens here\. It closes with a second sentence\.$/,
		);

		const uploads = await transcriptionUploads(obsidian);
		expect(uploads).toHaveLength(1);
		expect(uploads[0]).toMatchObject({
			method: "POST",
			authorization: "Bearer sk-journey-test",
			model: "gpt-transcribe",
			responseFormat: "json",
			fileName: "audio.wav",
			fileBytes: server.audio(show, spoken).length,
			riffWave: true,
			sha256: createHash("sha256").update(server.audio(show, spoken)).digest("hex"),
		});
		expect(server.requests()).toContain("/transcribe/1.wav");
		expect(
			await obsidian.dev.evalJsonAsync<string | null>(
				`app.plugins.plugins.${PLUGIN_ID}.api.transcript`,
			),
		).toBe(transcript);
	}, 60_000);

	test("J-TR-03 transcribing an episode whose feed publishes a transcript needs no API key and no audio", async () => {
		const context = getContext();
		const { obsidian, plugin, sandbox } = context;
		const podnewsVtt = await fs.readFile(
			path.resolve("tests/fixtures/transcripts/podnews-2026-10-05.vtt"),
			"utf8",
		);
		const captioned: FixtureEpisode = {
			title: "Captioned Episode",
			seconds: 4,
			pubDate: pubDate(0),
			transcripts: [
				{ path: "1.html", type: "text/html", absolute: true, body: "<p>Not this one.</p>" },
				{ path: "1.vtt", type: "text/vtt", body: podnewsVtt },
			],
		};
		const show: FixtureFeed = {
			title: "Journey Captions",
			slug: "captions",
			artwork: true,
			episodes: [captioned],
		};
		const server = await serve(show);
		await seedLibrary(context, server, {
			subscriptions: [show],
			current: storedEpisode(server, show, captioned),
		});
		await setMobileEmulation(obsidian, true);
		await closePodNotes(obsidian);
		await clearFeedCache(obsidian);
		await obsidian.dev.evalJsonAsync(
			"(async () => { await app.workspace.saveLayout(); return true; })()",
		);
		await reloadObsidian(obsidian);
		expect(await playerLeafCount(obsidian)).toBe(0);
		await installOpenAIStub(obsidian, "OpenAI must not be called.");
		onTestFinished(() => removeOpenAIStub(obsidian));
		await installDeepgramTripwire(obsidian);
		onTestFinished(() => removeDeepgramTripwire(obsidian));
		await installElevenLabsStub(obsidian, "ElevenLabs must not be called.", "Nor answer.");
		onTestFinished(() => removeElevenLabsStub(obsidian));
		const savedBefore = await plugin.data<Record<string, unknown>>().read();
		const requestsBefore = server.requests().length;

		await runCommand(obsidian, `${PLUGIN_ID}:podnotes-transcribe`);
		await sandbox.waitForExists("Transcripts/Journey Captions/Captioned Episode.md", {
			timeoutMs: 30_000,
		});
		await obsidian.waitFor(
			async () =>
				(await notices(obsidian)).some((notice) =>
					notice.endsWith("Saved the transcript the feed publishes."),
				),
			{ timeoutMs: 10_000, intervalMs: 100, message: "the published transcript notice" },
		);

		const transcript = await readVaultText(
			obsidian,
			sandbox.path("Transcripts/Journey Captions/Captioned Episode.md"),
		);
		const link = `obsidian://podnotes?episodeName=Captioned%20Episode&url=${encodeURIComponent(server.feedUrl(show))}&time=0.48`;
		expect(transcript.replace(/^Date: .+$/m, "Date: <date>")).toBe(
			"# Captioned Episode\n\nPodcast: Journey Captions\nDate: <date>\n\n" +
				`[00:00:00](${link}) From Potsdam in Brandenburg, Germany, the latest from podnews.net with Soundstack. The audio fiction podcast network Fable & Folly is to close at the end of the year. The network blames a change in podcast advertising for its closure, but the network says that the shows you love aren't going away, they're just headed to new homes. Through the end of the year, the company is helping producers migrate their shows and connect with new hosting and advertising partners. After we revealed that Apple Podcasts has dropped country-specific`,
		);
		expect(
			await obsidian.dev.evalJsonAsync<string | null>(
				`app.plugins.plugins.${PLUGIN_ID}.api.transcript`,
			),
		).toBe(transcript);
		const requests = server.requests().slice(requestsBefore);
		expect(requests).toContain("/captions/feed.xml");
		expect(requests.indexOf("/captions/1.vtt")).toBeGreaterThan(
			requests.indexOf("/captions/feed.xml"),
		);
		expect(server.requests()).not.toContain("/captions/1.html");
		expect(server.requests().filter((request) => request.endsWith(".wav"))).toEqual([]);
		expect(await transcriptionUploads(obsidian)).toEqual([]);
		expect(await deepgramRequests(obsidian)).toEqual([]);
		expect(await elevenLabsRequests(obsidian)).toEqual([]);
		const savedPaths = new Set(keyPaths(savedBefore));
		expect(
			keyPaths(await plugin.data<Record<string, unknown>>().read()).filter(
				(keyPath) => !savedPaths.has(keyPath),
			),
		).toEqual([]);
	}, 120_000);

	test("J-TR-04 a published transcript that fails offers the paid transcription, which runs only on request", async () => {
		const context = getContext();
		const { obsidian, sandbox } = context;
		const spoken: FixtureEpisode = {
			title: "Spoken Episode",
			seconds: 4,
			pubDate: pubDate(0),
			transcripts: [{ path: "1.vtt", type: "text/vtt" }],
		};
		const show: FixtureFeed = {
			title: "Journey Missing Captions",
			slug: "missing-captions",
			artwork: true,
			episodes: [spoken],
		};
		const server = await serve(show);
		const secretId = "podnotes-openai-api-key-434343";
		const previousSecret = await obsidian.dev.evalJson<string | null>(
			`app.secretStorage.getSecret(${jsLiteral(secretId)})`,
		);
		onTestFinished(() =>
			obsidian.dev.evalJson(
				previousSecret === null
					? `app.secretStorage.deleteSecret(${jsLiteral(secretId)}), true`
					: `app.secretStorage.setSecret(${jsLiteral(secretId)}, ${jsLiteral(previousSecret)}), true`,
			),
		);
		await obsidian.dev.evalJson(
			`app.secretStorage.setSecret(${jsLiteral(secretId)}, "sk-journey-test"), true`,
		);
		await seedLibrary(context, server, {
			subscriptions: [show],
			current: storedEpisode(server, show, spoken),
			transcription: { provider: "openai", secretId },
		});
		await installOpenAIStub(obsidian, "Paid transcript opens here. It closes here.");
		onTestFinished(() => removeOpenAIStub(obsidian));
		const notePath = "Transcripts/Journey Missing Captions/Spoken Episode.md";

		await runCommand(obsidian, `${PLUGIN_ID}:podnotes-transcribe`);
		await obsidian.waitFor(
			async () =>
				(await notices(obsidian)).some((notice) =>
					notice.endsWith(
						'The published transcript could not be fetched: Network response returned HTTP 404. Run "Transcribe current episode from audio" to transcribe it with OpenAI instead, which uses your API credit.',
					),
				),
			{
				timeoutMs: 30_000,
				intervalMs: 100,
				message: "the failed published transcript notice",
			},
		);

		expect(server.requests()).toContain("/missing-captions/1.vtt");
		expect(server.requests().filter((request) => request.endsWith(".wav"))).toEqual([]);
		expect(await transcriptionUploads(obsidian)).toEqual([]);
		expect(await sandbox.exists(notePath)).toBe(false);

		await runCommand(obsidian, `${PLUGIN_ID}:podnotes-transcribe-audio`);
		await sandbox.waitForExists(notePath, { timeoutMs: 30_000 });

		expect(await readVaultText(obsidian, sandbox.path(notePath))).toMatch(
			/^# Spoken Episode\n\nPodcast: Journey Missing Captions\nDate: .+\n\nPaid transcript opens here\. It closes here\.$/,
		);
		const uploads = await transcriptionUploads(obsidian);
		expect(uploads).toHaveLength(1);
		expect(uploads[0]).toMatchObject({
			authorization: "Bearer sk-journey-test",
			sha256: createHash("sha256").update(server.audio(show, spoken)).digest("hex"),
		});
		expect(server.requests()).toContain("/missing-captions/1.wav");
		expect(server.requests().filter((request) => request.endsWith(".vtt"))).toHaveLength(1);
	}, 60_000);

	test("J-TR-08 transcribing a public episode with ElevenLabs sends its address in place of its audio, and the note has timestamps and speaker labels", async () => {
		const context = getContext();
		const { obsidian, sandbox } = context;
		const spoken: FixtureEpisode = { title: "Spoken Episode", seconds: 4, pubDate: pubDate(0) };
		const show: FixtureFeed = {
			title: "Journey ElevenLabs",
			slug: "elevenlabs",
			artwork: true,
			episodes: [spoken],
		};
		const server = await serve(show);
		const secretId = "podnotes-elevenlabs-api-key-454545";
		const previousSecret = await obsidian.dev.evalJson<string | null>(
			`app.secretStorage.getSecret(${jsLiteral(secretId)})`,
		);
		onTestFinished(() =>
			obsidian.dev.evalJson(
				previousSecret === null
					? `app.secretStorage.deleteSecret(${jsLiteral(secretId)}), true`
					: `app.secretStorage.setSecret(${jsLiteral(secretId)}, ${jsLiteral(previousSecret)}), true`,
			),
		);
		await obsidian.dev.evalJson(
			`app.secretStorage.setSecret(${jsLiteral(secretId)}, "sk-journey-test"), true`,
		);
		await seedLibrary(context, server, {
			subscriptions: [show],
			current: storedEpisode(server, show, spoken),
			transcription: { provider: "elevenlabs", secretId },
		});
		await installElevenLabsStub(
			obsidian,
			"Journey transcript opens here.",
			"A second speaker answers.",
		);
		onTestFinished(() => removeElevenLabsStub(obsidian));
		const notePath = "Transcripts/Journey ElevenLabs/Spoken Episode.md";

		await runCommand(obsidian, `${PLUGIN_ID}:podnotes-transcribe`);
		await sandbox.waitForExists(notePath, { timeoutMs: 30_000 });

		const link = (time: number) =>
			`obsidian://podnotes?episodeName=Spoken%20Episode&url=${encodeURIComponent(server.feedUrl(show))}&time=${time}`;
		expect(
			(await readVaultText(obsidian, sandbox.path(notePath))).replace(
				/^Date: .+$/m,
				"Date: <date>",
			),
		).toBe(
			"# Spoken Episode\n\nPodcast: Journey ElevenLabs\nDate: <date>\n\n" +
				`[00:00:00](${link(0)}) **1:** Journey transcript opens here.\n\n` +
				`[00:00:12](${link(12)}) **2:** A second speaker answers.`,
		);
		expect(await elevenLabsRequests(obsidian)).toEqual([
			{
				method: "POST",
				apiKey: "sk-journey-test",
				model: "scribe_v3",
				diarize: "true",
				sourceUrl: server.mediaUrl(show, spoken),
				fileBytes: 0,
				sha256: null,
			},
		]);
		expect(server.requests().filter((request) => request.endsWith(".wav"))).toEqual([]);
	}, 60_000);

	describe("OpenRouter", () => {
		const secretId = "podnotes-openrouter-api-key-464646";
		/**
		 * Seeds `show` as playing `spoken` on OpenRouter's `model`, with a key, speaker labels
		 * on and the stub. The note names the speakers only when `labels`.
		 */
		const transcribeWithOpenRouter = async (
			show: FixtureFeed,
			spoken: FixtureEpisode,
			model: string,
			labels = true,
		) => {
			const context = getContext();
			const { obsidian, sandbox } = context;
			const server = await serve(show);
			const previousSecret = await obsidian.dev.evalJson<string | null>(
				`app.secretStorage.getSecret(${jsLiteral(secretId)})`,
			);
			onTestFinished(() =>
				obsidian.dev.evalJson(
					previousSecret === null
						? `app.secretStorage.deleteSecret(${jsLiteral(secretId)}), true`
						: `app.secretStorage.setSecret(${jsLiteral(secretId)}, ${jsLiteral(previousSecret)}), true`,
				),
			);
			await obsidian.dev.evalJson(
				`app.secretStorage.setSecret(${jsLiteral(secretId)}, "sk-or-journey-test"), true`,
			);
			await seedLibrary(context, server, {
				subscriptions: [show],
				current: storedEpisode(server, show, spoken),
				transcription: { provider: "openrouter", secretId, model },
			});
			await installOpenRouterStub(
				obsidian,
				"Journey transcript opens here.",
				"A second speaker answers.",
			);
			onTestFinished(() => removeOpenRouterStub(obsidian));
			const notePath = `Transcripts/${show.title}/${spoken.title}.md`;

			await runCommand(obsidian, `${PLUGIN_ID}:podnotes-transcribe`);
			await sandbox.waitForExists(notePath, { timeoutMs: 30_000 });

			const link = (time: number) =>
				`obsidian://podnotes?episodeName=Spoken%20Episode&url=${encodeURIComponent(server.feedUrl(show))}&time=${time}`;
			expect(
				(await readVaultText(obsidian, sandbox.path(notePath))).replace(
					/^Date: .+$/m,
					"Date: <date>",
				),
			).toBe(
				`# Spoken Episode\n\nPodcast: ${show.title}\nDate: <date>\n\n` +
					`[00:00:00](${link(0)}) ${labels ? "**1:** " : ""}Journey transcript opens here.\n\n` +
					`[00:00:12](${link(12)}) ${labels ? "**2:** " : ""}A second speaker answers.`,
			);
			expect(await openRouterCatalogReads(obsidian)).toEqual([null]);
			return server;
		};

		test("J-TR-09 a public episode goes to Scribe v3 by its address in one request, and its audio is not fetched", async () => {
			const { obsidian } = getContext();
			const spoken: FixtureEpisode = {
				title: "Spoken Episode",
				seconds: 4,
				pubDate: pubDate(0),
			};
			const show: FixtureFeed = {
				title: "Journey OpenRouter Scribe",
				slug: "openrouter-scribe",
				artwork: true,
				episodes: [spoken],
			};

			const server = await transcribeWithOpenRouter(show, spoken, "elevenlabs/scribe-v3");

			expect(await openRouterRequests(obsidian)).toEqual([
				{
					method: "POST",
					authorization: "Bearer sk-or-journey-test",
					contentType: "application/json",
					model: "elevenlabs/scribe-v3",
					diarize: true,
					granularities: ["word"],
					url: server.mediaUrl(show, spoken),
					audioBytes: 0,
					sha256: null,
				},
			]);
			expect(server.requests().filter((request) => request.endsWith(".wav"))).toEqual([]);
		}, 60_000);

		test("J-TR-10 Grok STT 2.0 gets the episode's audio as base64 in one request", async () => {
			const { obsidian } = getContext();
			const spoken: FixtureEpisode = {
				title: "Spoken Episode",
				seconds: 4,
				pubDate: pubDate(0),
			};
			const show: FixtureFeed = {
				title: "Journey OpenRouter Grok",
				slug: "openrouter-grok",
				artwork: true,
				episodes: [spoken],
			};

			const server = await transcribeWithOpenRouter(show, spoken, "");

			const audio = server.audio(show, spoken);
			expect(await openRouterRequests(obsidian)).toEqual([
				{
					method: "POST",
					authorization: "Bearer sk-or-journey-test",
					contentType: "application/json",
					model: "x-ai/grok-stt-2.0",
					diarize: true,
					granularities: ["word", "segment"],
					url: null,
					audioBytes: audio.byteLength,
					sha256: createHash("sha256").update(audio).digest("hex"),
				},
			]);
		}, 60_000);

		test.each([
			["J-TR-11", "mistralai/voxtral-mini-transcribe-3-0", "voxtral", []],
			["J-TR-12", "qwen/qwen3-asr-1.7b", "qwen", ["word"]],
		])(
			"%s %s gets the upload as multipart, and its note is timed without speaker labels",
			async (_id, model, slug, granularities) => {
				const { obsidian } = getContext();
				const spoken: FixtureEpisode = {
					title: "Spoken Episode",
					seconds: 4,
					pubDate: pubDate(0),
				};
				const show: FixtureFeed = {
					title: `Journey OpenRouter ${slug}`,
					slug: `openrouter-${slug}`,
					artwork: true,
					episodes: [spoken],
				};

				const server = await transcribeWithOpenRouter(show, spoken, model, false);

				const audio = server.audio(show, spoken);
				expect(await openRouterRequests(obsidian)).toEqual([
					{
						method: "POST",
						authorization: "Bearer sk-or-journey-test",
						contentType: expect.stringMatching(/^multipart\/form-data; boundary=/),
						model,
						diarize: false,
						granularities,
						url: null,
						audioBytes: audio.byteLength,
						sha256: createHash("sha256").update(audio).digest("hex"),
					},
				]);
			},
			60_000,
		);
	});

	test("J-TR-13 an OpenAI-compatible server on this machine gets the episode's audio, with no key, and its word times time the note", async () => {
		const context = getContext();
		const { obsidian, sandbox } = context;
		const spoken: FixtureEpisode = { title: "Spoken Episode", seconds: 4, pubDate: pubDate(0) };
		const show: FixtureFeed = {
			title: "Journey Own Server",
			slug: "own-server",
			artwork: true,
			episodes: [spoken],
		};
		const server = await serve(show);
		await seedLibrary(context, server, {
			subscriptions: [show],
			current: storedEpisode(server, show, spoken),
			transcription: {
				provider: "openai-compatible",
				secretId: "",
				model: "whisper-large-v3-turbo",
				serverUrl: `${server.transcriptionServerUrl}/`,
			},
		});
		const notePath = `Transcripts/${show.title}/${spoken.title}.md`;

		await runCommand(obsidian, `${PLUGIN_ID}:podnotes-transcribe`);
		await sandbox.waitForExists(notePath, { timeoutMs: 30_000 });

		const link = (time: number) =>
			`obsidian://podnotes?episodeName=Spoken%20Episode&url=${encodeURIComponent(server.feedUrl(show))}&time=${time}`;
		expect(
			(await readVaultText(obsidian, sandbox.path(notePath))).replace(
				/^Date: .+$/m,
				"Date: <date>",
			),
		).toBe(
			`# Spoken Episode\n\nPodcast: ${show.title}\nDate: <date>\n\n` +
				`[00:00:00](${link(0)}) ${SERVER_SPEECH[0]}\n\n` +
				`[00:00:12](${link(12)}) ${SERVER_SPEECH[1]}`,
		);
		const audio = server.audio(show, spoken);
		expect(server.transcriptions()).toEqual([
			{
				authorization: null,
				model: "whisper-large-v3-turbo",
				responseFormat: "verbose_json",
				timestampGranularities: ["word", "segment"],
				fileBytes: audio.byteLength,
				sha256: createHash("sha256").update(audio).digest("hex"),
			},
		]);
	}, 60_000);

	test("J-TR-05 feed text cannot give the transcript note a block ID or an inline field", async () => {
		const context = getContext();
		const { obsidian, sandbox } = context;
		const marked: FixtureEpisode = {
			title: "Marked Episode",
			seconds: 4,
			pubDate: pubDate(0),
			transcripts: [
				{
					path: "1.txt",
					type: "text/plain",
					body: "Normal text with a block marker ^v420-block\n\nv420-field:: injected value\n",
				},
			],
		};
		const show: FixtureFeed = {
			title: "Journey Marked Captions",
			slug: "marked-captions",
			artwork: true,
			episodes: [marked],
		};
		const server = await serve(show);
		await seedLibrary(context, server, {
			subscriptions: [show],
			current: storedEpisode(server, show, marked),
		});
		const notePath = sandbox.path("Transcripts/Journey Marked Captions/Marked Episode.md");

		const file = `app.vault.getAbstractFileByPath(${jsLiteral(notePath)})`;

		await runCommand(obsidian, `${PLUGIN_ID}:podnotes-transcribe`);
		await sandbox.waitForExists("Transcripts/Journey Marked Captions/Marked Episode.md", {
			timeoutMs: 30_000,
		});
		await obsidian.waitFor(
			() =>
				obsidian.dev.evalJson<boolean>(
					`Boolean(app.metadataCache.getFileCache(${file})?.sections)`,
				),
			{ timeoutMs: 30_000, intervalMs: 100, message: "the transcript note's metadata" },
		);
		const note = await obsidian.dev.evalJsonAsync<{ blocks: string[]; lines: string[] }>(
			`(async () => ({
				blocks: Object.keys(app.metadataCache.getFileCache(${file}).blocks ?? {}),
				lines: (await app.vault.read(${file})).split("\\n").slice(-3),
			}))()`,
		);
		await obsidian.dev.evalJsonAsync(`(async () => {
			window.__podnotesJourneyLeaf = app.workspace.getLeaf(true);
			await window.__podnotesJourneyLeaf.openFile(${file}, { state: { mode: "preview" } });
			return true;
		})()`);
		onTestFinished(() =>
			obsidian.dev.evalJson(
				"window.__podnotesJourneyLeaf?.detach(), delete window.__podnotesJourneyLeaf",
			),
		);
		const reading = () =>
			obsidian.dev.evalJson<string>(
				'window.__podnotesJourneyLeaf.view.containerEl.querySelector(".markdown-preview-view")?.textContent ?? ""',
			);
		await obsidian.waitFor(async () => (await reading()).includes("injected value"), {
			timeoutMs: 30_000,
			intervalMs: 100,
			message: "the transcript note in Reading view",
		});

		expect(note.blocks).toEqual([]);
		expect(note.lines).toEqual([
			"Normal text with a block marker \\^v420-block",
			"",
			"v420-field:\\: injected value",
		]);
		expect(await reading()).toContain("Normal text with a block marker ^v420-block");
		expect(await reading()).toContain("v420-field:: injected value");
	}, 90_000);

	test("J-TR-06 a hostile cue cannot freeze its transcript note in Live Preview, also when Obsidian reopens it", async () => {
		const context = getContext();
		const { obsidian, sandbox } = context;
		const hostile: FixtureEpisode = {
			title: "Hostile Episode",
			seconds: 4,
			pubDate: pubDate(0),
			transcripts: [
				{
					path: "1.vtt",
					type: "text/vtt",
					body: `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n${"|".repeat(3_000)} ${"<".repeat(6_000)} survived\n`,
				},
			],
		};
		const show: FixtureFeed = {
			title: "Journey Hostile Captions",
			slug: "hostile-captions",
			artwork: true,
			episodes: [hostile],
		};
		const server = await serve(show);
		await seedLibrary(context, server, {
			subscriptions: [show],
			current: storedEpisode(server, show, hostile),
		});
		const notePath = sandbox.path("Transcripts/Journey Hostile Captions/Hostile Episode.md");
		const opened = await transcribeAndTimeOpen(obsidian, notePath);
		const lines = opened.text.trimEnd().split("\n");

		expect(Math.max(...lines.map((line) => line.length))).toBeLessThan(2_300);
		expect(opened.text.split("\\|").length - 1).toBe(3_000);
		expect(opened.text.split("\\<").length - 1).toBe(6_000);
		expect(lines.at(-1)).toMatch(/\) survived$/);
		expect(opened.state).toMatchObject({ mode: "source", source: false });
		expect(opened.stallMs).toBeLessThan(5_000);
		expect(await reopenAndTimeOpen(obsidian, notePath)).toBeLessThan(5_000);

		const reopened = await reloadAndReadActiveTab(obsidian);

		expect(reopened.file).toBe(notePath);
		expect(reopened.state).toMatchObject({ mode: "source", source: false });
		expect(reopened.longestTaskMs).toBeLessThan(5_000);
	}, 240_000);

	test("J-TR-07 a body-only note of 64,000 escaped dollar signs opens in a wide Live Preview within 5 s, also when Obsidian reopens it", async () => {
		const context = getContext();
		const { obsidian, sandbox } = context;
		const dollars: FixtureEpisode = {
			title: "Dollar Episode",
			seconds: 4,
			pubDate: pubDate(0),
			transcripts: [{ path: "1.txt", type: "text/plain", body: "$".repeat(64_000) }],
		};
		const show: FixtureFeed = {
			title: "Journey Dollar Captions",
			slug: "dollar-captions",
			artwork: true,
			episodes: [dollars],
		};
		const server = await serve(show);
		await seedLibrary(context, server, {
			subscriptions: [show],
			current: storedEpisode(server, show, dollars),
			transcriptTemplate: "{{transcript}}",
		});
		await obsidian.exec("dev:cdp", {
			method: "Emulation.setDeviceMetricsOverride",
			params: JSON.stringify({
				width: 2560,
				height: 1440,
				deviceScaleFactor: 1,
				mobile: false,
			}),
		});
		onTestFinished(async () => {
			await obsidian.exec("dev:cdp", { method: "Emulation.clearDeviceMetricsOverride" });
		});
		const notePath = sandbox.path("Transcripts/Journey Dollar Captions/Dollar Episode.md");

		const opened = await transcribeAndTimeOpen(obsidian, notePath);
		const paragraphs = opened.text.split("\n\n");

		expect(paragraphs.join("")).toBe("\\$".repeat(64_000));
		expect(Math.max(...paragraphs.map((paragraph) => paragraph.length))).toBeLessThanOrEqual(
			2_000,
		);
		expect(opened.viewport).toBe("2560x1440");
		expect(opened.state).toMatchObject({ mode: "source", source: false });
		expect(opened.stallMs).toBeLessThan(5_000);
		expect(await reopenAndTimeOpen(obsidian, notePath)).toBeLessThan(5_000);

		const reopened = await reloadAndReadActiveTab(obsidian);

		expect(reopened.file).toBe(notePath);
		expect(reopened.viewport).toBe("2560x1440");
		expect(reopened.state).toMatchObject({ mode: "source", source: false });
		expect(reopened.longestTaskMs).toBeLessThan(5_000);
	}, 240_000);
});
