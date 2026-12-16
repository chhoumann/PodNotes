import { readFile, writeFile } from "node:fs/promises";
import type { PluginHandle, SandboxApi } from "obsidian-e2e";
import { describe, expect, onTestFinished, test } from "vitest";
import type DownloadedEpisode from "../../src/types/DownloadedEpisode";
import type { Episode } from "../../src/types/Episode";
import type { LocalEpisode } from "../../src/types/LocalEpisode";
import encodePodnotesURI from "../../src/utility/encodePodnotesURI";
import {
	createLocalEpisode,
	createPodNotesE2EHarness,
	invokePodNotesUri,
	type PodNotesData,
	seedAudio,
	waitForPlaybackState,
	evalJsonAsync,
	getPlaybackState,
	openPodNotesView,
} from "./harness";
import {
	jsLiteral,
	PLUGIN_ID,
	RELOAD_OPTIONS,
	VIEW_TYPE,
	WAIT_OPTS,
	waitForPodNotesReady,
} from "./runtime";

import { closeSettings, openPodNotesSettings } from "./journey/actions";
import { startFixtureServer } from "./journey/fixtures";

const getContext = createPodNotesE2EHarness("podnotes-runtime");

describe("PodNotes runtime", () => {
	test("registers commands, protocol handling, and the player view", async () => {
		const { obsidian } = getContext();

		await openPodNotesView(obsidian);

		const state = await obsidian.dev.evalJson<{
			captureUsesCallback: boolean;
			captureUsesEditorCallback: boolean;
			captureUsesEditorCheckCallback: boolean;
			hasCaptureSegment10Command: boolean;
			hasCaptureSegment20Command: boolean;
			hasProtocolHandler: boolean;
			hasRateCommands: boolean;
			hasShowCommand: boolean;
			viewCount: number;
		}>(`
			(() => ({
				captureUsesCallback:
					typeof app.commands?.commands?.[${jsLiteral(`${PLUGIN_ID}:capture-timestamp`)}]?.callback === "function",
				captureUsesEditorCallback:
					typeof app.commands?.commands?.[${jsLiteral(`${PLUGIN_ID}:capture-timestamp`)}]?.editorCallback === "function",
				captureUsesEditorCheckCallback:
					typeof app.commands?.commands?.[${jsLiteral(`${PLUGIN_ID}:capture-timestamp`)}]?.editorCheckCallback === "function",
				hasCaptureSegment10Command: Boolean(app.commands?.commands?.[${jsLiteral(`${PLUGIN_ID}:capture-segment-10s`)}]),
				hasCaptureSegment20Command: Boolean(app.commands?.commands?.[${jsLiteral(`${PLUGIN_ID}:capture-segment-20s`)}]),
				hasProtocolHandler: (app.workspace.protocolHandlers ?? app.workspace.protocolHandler?.handlers)?.has(${jsLiteral(PLUGIN_ID)}) ?? false,
				hasRateCommands: [
					${jsLiteral(`${PLUGIN_ID}:increase-playback-rate`)},
					${jsLiteral(`${PLUGIN_ID}:decrease-playback-rate`)},
					${jsLiteral(`${PLUGIN_ID}:reset-playback-rate`)},
				].every((id) => Boolean(app.commands?.commands?.[id])),
				hasShowCommand: Boolean(app.commands?.commands?.[${jsLiteral(`${PLUGIN_ID}:podnotes-show-leaf`)}]),
				viewCount: app.workspace.getLeavesOfType(${jsLiteral(VIEW_TYPE)}).length,
			}))()
		`);

		expect(state).toMatchObject({
			captureUsesCallback: true,
			captureUsesEditorCallback: false,
			captureUsesEditorCheckCallback: false,
			hasCaptureSegment10Command: true,
			hasCaptureSegment20Command: true,
			hasRateCommands: true,
			hasProtocolHandler: true,
			hasShowCommand: true,
		});
		expect(state.viewCount).toBeGreaterThan(0);
		expect(await obsidian.dev.runtimeErrors()).toEqual([]);
	});

	test("podnotes:status reports live playback after reload without returning the local file", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const episode = createLocalEpisode("Status", await seedAudio(obsidian, sandbox));
		await seedRuntimeData(plugin, sandbox, episode, { currentEpisode: episode });
		await waitForPodNotesReady(obsidian);
		const status = async () => JSON.parse((await obsidian.exec("podnotes:status")).stdout);

		expect(await status()).toMatchObject({ loaded: true, isPlaying: false });
		await invokePodNotesUri(obsidian, episode, 42);
		await waitForPlaybackState(
			obsidian,
			(state) => state.isPlaying && (state.currentTime ?? 0) > 42,
		);
		const playing = await status();
		expect(playing).toEqual({
			loaded: true,
			isPlaying: true,
			currentTime: expect.any(Number),
			duration: 600,
			playbackRate: 1,
			queueLength: 0,
			feedCount: 0,
		});
		expect(playing.currentTime).toBeGreaterThan(42);
	});

	test("a file URI outside the vault cannot supply an episode transcript", async () => {
		const { obsidian } = getContext();
		// 1.15.1 returns a real TExternalFile for this URI. The floor returns null.
		const outside = new URL("../../manifest.json", import.meta.url).href;
		const transcript = await evalJsonAsync<string | null>(
			obsidian,
			`(async () => {
			const { api, settings } = app.plugins.plugins.podnotes;
			const original = settings.transcript.path;
			try {
				settings.transcript.path = ${jsLiteral(outside)};
				return await api.getTranscript({ title: "Test", podcastName: "Test" });
			} finally {
				settings.transcript.path = original;
			}
		})()`,
		);
		expect(transcript).toBeNull();
	});

	test("opens timestamp URI links at requested progress even after an episode is played", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = createLocalEpisode("E2E Finished Episode", audioPath);

		await seedRuntimeData(plugin, sandbox, episode, {
			played: { duration: 3600, time: 3600 },
			timestampTemplate: "- {{linktime}}",
		});
		await waitForPodNotesReady(obsidian);
		await openPodNotesView(obsidian);

		await invokePodNotesUri(obsidian, episode, 240);

		const state = await waitForPlaybackState(
			obsidian,
			(value) =>
				value.hasPlayer &&
				value.title === episode.title &&
				value.isPlaying &&
				(value.currentTime ?? 0) > 240,
		);

		expect(state.currentTime).toBeLessThan(244);
	});

	test("preserves zero-second timestamp URI links at runtime", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = createLocalEpisode("E2E Zero Second Episode", audioPath);

		await seedRuntimeData(plugin, sandbox, episode, {
			played: { duration: 3600, time: 3600 },
			timestampTemplate: "- {{linktime}}",
		});
		await waitForPodNotesReady(obsidian);
		await openPodNotesView(obsidian);

		await invokePodNotesUri(obsidian, episode, 0);

		const state = await waitForPlaybackState(
			obsidian,
			(value) =>
				value.hasPlayer &&
				value.title === episode.title &&
				value.isPlaying &&
				(value.currentTime ?? 0) > 0,
		);

		expect(state.currentTime).toBeLessThan(4);
	});

	test("seeks immediately when the linked episode is already loaded", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = createLocalEpisode("E2E Already Loaded Episode", audioPath);

		await seedRuntimeData(plugin, sandbox, episode, {
			currentEpisode: episode,
			timestampTemplate: "- {{linktime}}",
		});
		await waitForPodNotesReady(obsidian);
		await openPodNotesView(obsidian);
		await invokePodNotesUri(obsidian, episode, 30);
		await waitForPlaybackState(
			obsidian,
			(value) => value.isPlaying && (value.currentTime ?? 0) > 30,
		);

		await invokePodNotesUri(obsidian, episode, 12);

		const state = await waitForPlaybackState(
			obsidian,
			(value) =>
				value.title === episode.title &&
				value.isPlaying &&
				(value.currentTime ?? 0) >= 12 &&
				(value.currentTime ?? 0) < 16,
		);

		expect(state.title).toBe(episode.title);
		expect(await obsidian.dev.notices()).not.toContainEqual(
			expect.objectContaining({ message: "Episode not found" }),
		);
	});

	test("captures a linked timestamp into the active editor", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = createLocalEpisode("E2E Capture Episode", audioPath);
		const notePath = sandbox.path("capture-target.md");

		await seedRuntimeData(plugin, sandbox, episode, {
			currentEpisode: episode,
			timestampTemplate: "- {{linktime}}",
		});
		await waitForPodNotesReady(obsidian);
		await openMarkdownFile(obsidian, notePath);
		await setPlayback(obsidian, { currentTime: 125, paused: true });

		await obsidian.command(`${PLUGIN_ID}:capture-timestamp`).run();

		const expectedLink = `- ${expectedTimestampLink("00:02:05", episode, 125)}`;
		const content = await sandbox.waitForContent(
			"capture-target.md",
			(value) => value.includes(expectedLink),
			WAIT_OPTS,
		);

		expect(content).toContain(expectedLink);
		expect(content).toContain("obsidian://podnotes");
		expect(content).toContain("episodeName=E2E%20Capture%20Episode");
		expect(content).toContain("time=125");
	});

	test("captures a linked segment into the active editor", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = createLocalEpisode("E2E Capture Segment Episode", audioPath);
		const notePath = sandbox.path("capture-segment-target.md");

		await seedRuntimeData(plugin, sandbox, episode, {
			currentEpisode: episode,
			timestampTemplate: "- {{linktime}}",
		});
		await waitForPodNotesReady(obsidian);
		await openMarkdownFile(obsidian, notePath);
		await setPlayback(obsidian, { currentTime: 125, paused: true });

		await obsidian.command(`${PLUGIN_ID}:capture-segment-10s`).run();

		const expectedLink = `- ${expectedTimestampLink("00:01:55-00:02:05", episode, 115, 125)}`;
		const content = await sandbox.waitForContent(
			"capture-segment-target.md",
			(value) => value.includes(expectedLink),
			WAIT_OPTS,
		);

		expect(content).toContain(expectedLink);
		expect(content).toContain("time=115");
		expect(content).toContain("endTime=125");

		await obsidian.command(`${PLUGIN_ID}:capture-segment-20s`).run();
		const expected20SecondLink = expectedTimestampLink("00:01:45-00:02:05", episode, 105, 125);
		const contentWithBothSegments = await sandbox.waitForContent(
			"capture-segment-target.md",
			(value) => value.includes(expected20SecondLink),
			WAIT_OPTS,
		);

		expect(contentWithBothSegments).toContain(expected20SecondLink);
	});

	test("stops playback when a segment URI reaches its end", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = createLocalEpisode("E2E Segment URI Episode", audioPath);

		await seedRuntimeData(plugin, sandbox, episode, {
			timestampTemplate: "- {{linktime}}",
		});
		await waitForPodNotesReady(obsidian);
		await openPodNotesView(obsidian);

		await invokePodNotesUri(obsidian, episode, 115, 118);

		await waitForPlaybackState(
			obsidian,
			(value) =>
				value.hasPlayer &&
				value.title === episode.title &&
				value.isPlaying &&
				(value.currentTime ?? 0) > 115,
		);

		const state = await waitForPlaybackState(
			obsidian,
			(value) =>
				value.title === episode.title && !value.isPlaying && value.currentTime === 118,
		);

		expect(state).toMatchObject({
			currentTime: 118,
			isPlaying: false,
			title: episode.title,
		});
	});

	test("playback-rate commands update the live player rate and reset to the configured default", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = createLocalEpisode("E2E Rate Command Episode", audioPath);

		await seedRuntimeData(plugin, sandbox, episode, {
			currentEpisode: episode,
			defaultPlaybackRate: 1.5,
		});
		await waitForPodNotesReady(obsidian);
		await openPodNotesView(obsidian);
		await invokePodNotesUri(obsidian, episode, 0);
		await waitForPlaybackState(obsidian, (value) => value.hasPlayer && value.isPlaying);
		await waitForPlaybackRate(obsidian, 1.5);

		await obsidian.command(`${PLUGIN_ID}:increase-playback-rate`).run();
		await waitForPlaybackRate(obsidian, 1.6);

		await obsidian.command(`${PLUGIN_ID}:decrease-playback-rate`).run();
		await obsidian.command(`${PLUGIN_ID}:decrease-playback-rate`).run();
		await waitForPlaybackRate(obsidian, 1.4);

		await obsidian.command(`${PLUGIN_ID}:reset-playback-rate`).run();
		const rate = await waitForPlaybackRate(obsidian, 1.5);

		expect(rate).toMatchObject({
			api: 1.5,
			audio: 1.5,
			pill: "1.5×",
		});
	});

	test("previous-track Media Session action captures a timestamp into the active editor", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = createLocalEpisode("E2E Headphone Capture Episode", audioPath);
		const notePath = sandbox.path("headphone-capture-target.md");

		await seedRuntimeData(plugin, sandbox, episode, {
			currentEpisode: episode,
			timestampTemplate: "- {{linktime}}",
		});
		await installMediaSessionRecorder(obsidian);
		try {
			await waitForPodNotesReady(obsidian);
			await openMarkdownFile(obsidian, notePath);
			await setPlayback(obsidian, { currentTime: 95, paused: true });

			const action = await invokeRecordedMediaSessionAction(obsidian, "previoustrack");
			expect(action).toMatchObject({
				action: "previoustrack",
				ok: true,
			});

			const expectedLink = `- ${expectedTimestampLink("00:01:35", episode, 95)}`;
			const content = await sandbox.waitForContent(
				"headphone-capture-target.md",
				(value) => value.includes(expectedLink),
				WAIT_OPTS,
			);

			expect(content).toContain(expectedLink);
		} finally {
			await restoreMediaSessionRecorder(obsidian);
		}
	});

	test("previous-track Media Session action appends to the episode note with no editor open", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = createLocalEpisode("E2E Background Capture Episode", audioPath);
		const noteRelativePath = `${episode.title}.md`;

		await seedRuntimeData(plugin, sandbox, episode, {
			currentEpisode: episode,
			note: {
				path: sandbox.path("{{title}}.md"),
				template: "# {{title}}\n",
			},
			timestampTemplate: "- {{linktime}}",
		});
		await installMediaSessionRecorder(obsidian);
		try {
			await waitForPodNotesReady(obsidian);
			await obsidian.dev.evalJson<boolean>(`
				(() => {
					app.workspace.detachLeavesOfType("markdown");
					return true;
				})()
			`);
			await openPodNotesView(obsidian);
			await setPlayback(obsidian, { currentTime: 185, paused: true });

			const noEditor = await obsidian.dev.evalJson<boolean>(`
				!app.workspace.activeEditor?.editor &&
					app.workspace.getLeavesOfType("markdown").length === 0
			`);
			expect(noEditor).toBe(true);

			const action = await invokeRecordedMediaSessionAction(obsidian, "previoustrack");
			expect(action).toMatchObject({
				action: "previoustrack",
				ok: true,
			});

			const expectedLink = `- ${expectedTimestampLink("00:03:05", episode, 185)}`;
			const content = await sandbox.waitForContent(
				noteRelativePath,
				(value) => value.includes(expectedLink),
				WAIT_OPTS,
			);

			expect(content).toContain("# E2E Background Capture Episode");
			expect(content).toContain(expectedLink);
		} finally {
			await restoreMediaSessionRecorder(obsidian);
		}
	});

	test("previous track follows the mapping chosen in Settings, with no reload", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = createLocalEpisode("E2E Remapped Headset Episode", audioPath);
		const notePath = sandbox.path("remapped-headset-target.md");

		await seedRuntimeData(plugin, sandbox, episode, {
			currentEpisode: episode,
			timestampTemplate: "- {{linktime}}",
		});
		await installMediaSessionRecorder(obsidian);
		try {
			await waitForPodNotesReady(obsidian);
			await openMarkdownFile(obsidian, notePath);
			await setPlayback(obsidian, { currentTime: 95, paused: true });
			await invokeRecordedMediaSessionAction(obsidian, "previoustrack");
			await sandbox.waitForContent(
				"remapped-headset-target.md",
				(value) => value.includes(expectedTimestampLink("00:01:35", episode, 95)),
				WAIT_OPTS,
			);

			await openPodNotesSettings(obsidian);
			await chooseSettingOption(obsidian, "Previous track", "Back by the skip length");
			await closeSettings(obsidian);
			await plugin.waitForData<{ headsetPreviousTrack?: string }>(
				(data) => data.headsetPreviousTrack === "skipBackward",
				WAIT_OPTS,
			);
			const before = await sandbox.read("remapped-headset-target.md");

			await invokeRecordedMediaSessionAction(obsidian, "previoustrack");

			expect((await getPlaybackState(obsidian)).currentTime).toBe(80);
			expect(await sandbox.read("remapped-headset-target.md")).toBe(before);
		} finally {
			await restoreMediaSessionRecorder(obsidian);
		}
	});

	test("Previous chapter keeps the position when its chapter file cannot be loaded", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const server = await startFixtureServer([]);
		onTestFinished(() => server.stop());
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = {
			...createLocalEpisode("E2E Unavailable Chapters", audioPath),
			chaptersUrl: server.feedUrl({
				title: "Missing chapters",
				slug: "missing-chapters",
				artwork: false,
				episodes: [],
			}),
		};
		await seedRuntimeData(plugin, sandbox, episode, { currentEpisode: episode });
		await installMediaSessionRecorder(obsidian);
		try {
			await waitForPodNotesReady(obsidian);
			await setPlayback(obsidian, { currentTime: 95, paused: true });
			await openPodNotesSettings(obsidian);
			await chooseSettingOption(obsidian, "Previous track", "Previous chapter");
			await closeSettings(obsidian);

			await obsidian.waitFor(
				async () => {
					await invokeRecordedMediaSessionAction(obsidian, "previoustrack");
					return server.requests().length >= 2;
				},
				{ ...WAIT_OPTS, message: "failed chapter request to finish and retry" },
			);

			expect((await getPlaybackState(obsidian)).currentTime).toBe(95);
		} finally {
			await restoreMediaSessionRecorder(obsidian);
		}
	});

	test("the Media Session shows the episode, and each of its actions drives the player", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = createLocalEpisode("E2E Media Session Episode", audioPath);

		await seedRuntimeData(plugin, sandbox, episode, { currentEpisode: episode });
		await installMediaSessionRecorder(obsidian);
		try {
			await waitForPodNotesReady(obsidian);
			expect(await getMediaSession(obsidian)).toEqual({
				actions: [...MEDIA_SESSION_ACTIONS].sort(),
				metadata: { title: episode.title, artist: "local file", album: "PodNotes" },
				playbackState: "none",
				position: null,
			});

			await invokeRecordedMediaSessionAction(obsidian, "play");
			await waitForPlaybackState(
				obsidian,
				(state) => state.isPlaying && (state.currentTime ?? 0) > 0,
			);
			const playing = await waitForMediaSession(
				obsidian,
				(session) => session.position !== null,
			);
			expect(playing).toMatchObject({
				playbackState: "playing",
				position: { duration: 600, playbackRate: 1 },
			});

			await invokeRecordedMediaSessionAction(obsidian, "pause");
			await waitForPlaybackState(obsidian, (state) => !state.isPlaying);
			await invokeRecordedMediaSessionAction(obsidian, "seekto", { seekTime: 100 });
			expect(await getMediaSession(obsidian)).toMatchObject({
				playbackState: "paused",
				position: { duration: 600, position: 100 },
			});

			await invokeRecordedMediaSessionAction(obsidian, "seekforward", { seekOffset: 99 });
			expect((await getPlaybackState(obsidian)).currentTime).toBe(115);
			await invokeRecordedMediaSessionAction(obsidian, "seekbackward", { seekOffset: 99 });
			expect((await getPlaybackState(obsidian)).currentTime).toBe(100);
			await invokeRecordedMediaSessionAction(obsidian, "nexttrack");
			expect((await getPlaybackState(obsidian)).currentTime).toBe(115);
			await invokeRecordedMediaSessionAction(obsidian, "play");
			await waitForPlaybackState(obsidian, (state) => state.isPlaying);

			await plugin.disable();
			expect(await getMediaSession(obsidian)).toEqual({
				actions: [],
				metadata: null,
				playbackState: "none",
				position: null,
			});
		} finally {
			await restoreMediaSessionRecorder(obsidian);
			await plugin.enable();
			await waitForPodNotesReady(obsidian);
		}
	});

	test("a level set before a restored episode plays survives it, and the next episode starts at the default speed", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const restored = createLocalEpisode("E2E Restored Levels Episode", audioPath);
		const next = createLocalEpisode("E2E Next Levels Episode", audioPath);

		await seedRuntimeData(plugin, sandbox, next, {
			currentEpisode: restored,
			defaultPlaybackRate: 1.8,
		});
		await waitForPodNotesReady(obsidian);
		await openPodNotesView(obsidian);
		await setVolume(obsidian, 0.5);
		await obsidian.dev.evalJson(`(() => {
			const api = app.plugins.plugins.${PLUGIN_ID}.api;
			api.playbackRate = 2.3;
			api.start();
			return true;
		})()`);
		await waitForPlaybackState(
			obsidian,
			(state) =>
				state.title === restored.title && state.isPlaying && (state.currentTime ?? 0) > 0,
		);
		expect(await getLevels(obsidian)).toEqual({ api: [0.5, 2.3], audio: [0.5, 2.3] });
		await plugin.waitForData<PodNotesData>((data) => data.defaultVolume === 0.5, WAIT_OPTS);

		await invokePodNotesUri(obsidian, next, 0);
		await waitForPlaybackState(
			obsidian,
			(state) =>
				state.title === next.title && state.isPlaying && (state.currentTime ?? 0) > 0,
		);
		expect(await getLevels(obsidian)).toEqual({ api: [0.5, 1.8], audio: [0.5, 1.8] });

		await plugin.disable();
		await plugin.enable();
		await waitForPodNotesReady(obsidian);
		expect(await getVolume(obsidian)).toBe(0.5);
		expect(await plugin.data<PodNotesData>().read()).toMatchObject({
			defaultVolume: 0.5,
			defaultPlaybackRate: 1.8,
		});
	});

	test("persists API volume changes and clamps out-of-range values", async () => {
		const { obsidian, plugin } = getContext();

		await plugin.updateDataAndReload<PodNotesData>((data) => {
			data.defaultVolume = 1;
		}, RELOAD_OPTIONS);
		await waitForPodNotesReady(obsidian);

		await setVolume(obsidian, 0.42);
		await plugin.waitForData<PodNotesData>((data) => data.defaultVolume === 0.42, WAIT_OPTS);

		await setVolume(obsidian, 1.5);
		const data = await plugin.waitForData<PodNotesData>(
			(value) => value.defaultVolume === 1,
			WAIT_OPTS,
		);
		const runtimeVolume = await getVolume(obsidian);

		expect(data.defaultVolume).toBe(1);
		expect(runtimeVolume).toBe(1);
	});

	test("migrates legacy dates and credentials before runtime hydration", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const isoDate = "2024-03-01T10:05:03.000Z";
		const episode = {
			...createLocalEpisode("E2E Legacy Date Episode", audioPath),
			episodeDate: isoDate as unknown as Date,
		};
		await evalJsonAsync<boolean>(
			obsidian,
			`(() => {
				app.secretStorage.setSecret("podnotes-openai-api-key", "unrelated-openai-sentinel");
				app.secretStorage.setSecret("podnotes-deepgram-api-key", "unrelated-deepgram-sentinel");
				return true;
			})()`,
		);

		await seedRuntimeData(plugin, sandbox, episode, {
			currentEpisode: episode,
			legacyData: true,
			legacySecrets: { openAI: "e2e-openai-secret", deepgram: "e2e-deepgram-secret" },
			note: {
				path: sandbox.path("legacy-date-note.md"),
				template: "date: {{date:YYYY-MM-DD}}\n",
			},
		});
		await waitForPodNotesReady(obsidian);

		const beforeSave = await plugin.data<PodNotesData>().read();
		expect(beforeSave.schemaVersion).toBe(2);
		expect(beforeSave.openAIApiKey).toBeUndefined();
		expect(beforeSave.diarizationApiKey).toBeUndefined();
		expect(beforeSave.openAISecretId).toMatch(/^podnotes-openai-api-key(?:-\d+)?$/);
		expect(beforeSave.deepgramSecretId).toMatch(/^podnotes-deepgram-api-key(?:-\d+)?$/);
		expect(beforeSave.openAISecretId).not.toBe("podnotes-openai-api-key");
		expect(beforeSave.deepgramSecretId).not.toBe("podnotes-deepgram-api-key");
		expect(beforeSave.legacyExtension).toEqual({ enabled: true });
		const storedSecrets = await evalJsonAsync<{
			openAI: boolean;
			deepgram: boolean;
			openAISentinel: string | null;
			deepgramSentinel: string | null;
		}>(
			obsidian,
			`(() => {
				const settings = app.plugins.plugins.${PLUGIN_ID}.settings;
				return {
					openAI: app.secretStorage.getSecret(settings.openAISecretId) === "e2e-openai-secret",
					deepgram: app.secretStorage.getSecret(settings.deepgramSecretId) === "e2e-deepgram-secret",
					openAISentinel: app.secretStorage.getSecret("podnotes-openai-api-key"),
					deepgramSentinel: app.secretStorage.getSecret("podnotes-deepgram-api-key"),
				};
			})()`,
		);
		expect(storedSecrets).toEqual({
			openAI: true,
			deepgram: true,
			openAISentinel: "unrelated-openai-sentinel",
			deepgramSentinel: "unrelated-deepgram-sentinel",
		});
		const runtimeDate = await evalJsonAsync<{ isDate: boolean; iso: string }>(
			obsidian,
			`(() => {
				const value = app.plugins.plugins.${PLUGIN_ID}.settings.currentEpisode.episodeDate;
				return { isDate: value instanceof Date, iso: value.toISOString() };
			})()`,
		);
		expect(runtimeDate).toEqual({ isDate: true, iso: isoDate });

		await obsidian.command(`${PLUGIN_ID}:create-podcast-note`).run();
		const note = await sandbox.waitForContent(
			"legacy-date-note.md",
			(value) => value.includes("date: 2024-03-01"),
			WAIT_OPTS,
		);
		expect(note).toContain("date: 2024-03-01");

		await setVolume(obsidian, 0.42);
		const persisted = await plugin.waitForData<PodNotesData>(
			(data) => data.schemaVersion === 2 && data.defaultVolume === 0.42,
			WAIT_OPTS,
		);
		expect(persisted.legacyExtension).toEqual({ enabled: true });
		expect(persisted.currentEpisode?.episodeDate).toBe(isoDate);
		const idsBeforeReload = await obsidian.dev.evalJson<string[]>(
			'app.secretStorage.listSecrets().filter((id) => id.startsWith("podnotes-openai-api-key") || id.startsWith("podnotes-deepgram-api-key")).sort()',
		);
		await plugin.reload(RELOAD_OPTIONS);
		await waitForPodNotesReady(obsidian);
		const afterReload = await plugin.data<PodNotesData>().read();
		const idsAfterReload = await obsidian.dev.evalJson<string[]>(
			'app.secretStorage.listSecrets().filter((id) => id.startsWith("podnotes-openai-api-key") || id.startsWith("podnotes-deepgram-api-key")).sort()',
		);
		expect(idsAfterReload).toEqual(idsBeforeReload);
		expect(afterReload.openAISecretId).toBe(beforeSave.openAISecretId);
		expect(afterReload.deepgramSecretId).toBe(beforeSave.deepgramSecretId);
		expect(afterReload.openAIApiKey).toBeUndefined();
		expect(afterReload.diarizationApiKey).toBeUndefined();
		expect(await obsidian.dev.runtimeErrors()).toEqual([]);
	});

	test("renders feed-controlled Markdown punctuation only as visible text", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const attacks = [
			{
				id: "link",
				title: String.raw`\[click\](//attacker.example/phish)`,
				encoded: String.raw`\\\[click\\\]\(//attacker\.example/phish\)`,
				visible: String.raw`\[click\](//attacker.example/phish)`,
			},
			{ id: "heading", title: "# forged heading", encoded: String.raw`\# forged heading` },
			{ id: "quote", title: "> forged quote", encoded: "&gt; forged quote" },
			{ id: "thematic", title: "---", encoded: String.raw`\-\-\-` },
			{ id: "list", title: "- forged list", encoded: String.raw`\- forged list` },
			{ id: "ordered", title: "1. forged list", encoded: String.raw`1\. forged list` },
			{
				id: "setext",
				title: "===",
				encoded: String.raw`\=\=\=`,
				template: "safe\n{{title}}\n",
			},
			{ id: "tilde-fence", title: "~~~dataviewjs", encoded: String.raw`\~\~\~dataviewjs` },
			{ id: "backtick-fence", title: "```dataviewjs", encoded: "\\`\\`\\`dataviewjs" },
			{
				id: "html",
				title: '<img src="//attacker.example/pixel">',
				encoded: '&lt;img src\\="//attacker\\.example/pixel"&gt;',
			},
			{
				id: "entity",
				title: "&lt;script&gt;",
				encoded: "&amp;lt;script&amp;gt;",
			},
		] as const;

		for (const attack of attacks) {
			const notePath = sandbox.path(`template-escaping-${attack.id}.md`);
			const episode = createLocalEpisode(attack.title, audioPath);
			const template = "template" in attack ? attack.template : "{{title}}\n";

			await seedRuntimeData(plugin, sandbox, episode, {
				currentEpisode: episode,
				note: { path: notePath, template },
			});
			await waitForPodNotesReady(obsidian);

			// The command returns before openFile settles, so observe its completion
			// before changing the Markdown view mode.
			await obsidian.dev.evalJson(`(() => {
				const prototype = Object.getPrototypeOf(app.workspace.getLeaf());
				const original = prototype.openFile;
				window.__podnotesNoteOpen = { prototype, original, done: false };
				prototype.openFile = function(file, ...args) {
					const opening = original.call(this, file, ...args);
					if (file.path === ${jsLiteral(notePath)}) {
						void opening.then(
							() => { window.__podnotesNoteOpen.done = true; },
							(error) => { window.__podnotesNoteOpen.error = String(error); },
						);
					}
					return opening;
				};
				return true;
			})()`);
			try {
				await obsidian.command(`${PLUGIN_ID}:create-podcast-note`).run();
				const opened = await obsidian.waitFor(
					() =>
						obsidian.dev.evalJson<{ error: string | null } | false>(`(() => {
						const { done, error } = window.__podnotesNoteOpen;
						return done || error ? { error: error ?? null } : false;
					})()`),
					{ ...WAIT_OPTS, message: `${notePath} to finish opening` },
				);
				if (opened.error) throw new Error(opened.error);
			} finally {
				await obsidian.dev.evalJson(`(() => {
					const { prototype, original } = window.__podnotesNoteOpen;
					prototype.openFile = original;
					delete window.__podnotesNoteOpen;
					return true;
				})()`);
			}
			const content = await sandbox.waitForContent(
				`template-escaping-${attack.id}.md`,
				(value) => value.includes(attack.encoded),
				WAIT_OPTS,
			);
			expect(content).toContain(attack.encoded);

			await evalJsonAsync<boolean>(
				obsidian,
				`
				(async () => {
					const file = app.vault.getAbstractFileByPath(${jsLiteral(notePath)});
					if (!file) throw new Error("Template escaping note was not created.");
					const leaf = app.workspace.getLeavesOfType("markdown").find(
						(candidate) => candidate.view?.file?.path === file.path,
					);
					if (!leaf) throw new Error("Template escaping note was not opened.");
					await leaf.setViewState({
						type: "markdown",
						state: { file: file.path, mode: "preview" },
						active: true,
					});
					await app.workspace.revealLeaf(leaf);
					return true;
				})()
			`,
			);

			const visible = "visible" in attack ? attack.visible : attack.title;
			await obsidian.waitFor(
				async () =>
					await obsidian.dev.evalJson<boolean>(`
						(() => {
							const preview = document.querySelector(
								".workspace-leaf.mod-active .markdown-preview-view",
							);
							return Boolean(preview?.textContent?.includes(${jsLiteral(visible)}));
						})()
					`),
				WAIT_OPTS,
			);

			const preview = await obsidian.dev.evalJson<{
				forbiddenElements: string[];
				text: string;
			}>(`
				(() => {
					const preview = document.querySelector(
						".workspace-leaf.mod-active .markdown-preview-view",
					);
					const forbidden = "h1,h2,h3,h4,h5,h6,blockquote,hr,ul,ol,pre,code,a,img,script,iframe,video,audio,table";
					return {
						forbiddenElements: Array.from(preview?.querySelectorAll(forbidden) ?? []).map(
							(element) => element.tagName.toLowerCase(),
						),
						text: preview?.textContent ?? "",
					};
				})()
			`);

			expect(preview.text).toContain(visible);
			expect(preview.forbiddenElements).toEqual([]);
		}

		expect(await obsidian.dev.runtimeErrors()).toEqual([]);
	}, 60_000);

	test("refuses a future schema without modifying its data", async () => {
		const { obsidian, plugin } = getContext();
		const original = await plugin.data<PodNotesData>().read();
		const future = {
			...original,
			schemaVersion: 3,
			legacyExtension: { enabled: true },
		};

		await plugin.disable();
		await plugin.data<PodNotesData>().write(future);
		try {
			await plugin.enable().catch(() => undefined);
			await obsidian.waitFor(
				async () =>
					(await obsidian.dev.notices()).some(
						(notice) =>
							notice.message ===
							"PodNotes data schema v3 requires a newer version of PodNotes. The file was not modified.",
					),
				{ ...WAIT_OPTS, message: "PodNotes to report the unsupported schema" },
			);

			const after = await plugin.data<PodNotesData>().read();
			const state = await obsidian.dev.evalJson<{ hasCommand: boolean; ready: boolean }>(
				`(() => ({
					hasCommand: Boolean(app.commands.commands[${jsLiteral(`${PLUGIN_ID}:podnotes-show-leaf`)}]),
					ready: app.plugins.plugins.${PLUGIN_ID}?.isReady === true,
				}))()`,
			);
			expect(after).toEqual(future);
			expect(state).toEqual({ hasCommand: false, ready: false });
		} finally {
			await plugin.data<PodNotesData>().write(original);
			// A failed onload can leave Obsidian's enabled flag set without a live
			// plugin instance. Start the restored enable operation without awaiting
			// its manager promise: after a rejected onload Obsidian can leave that
			// promise pending even though the plugin becomes live. The readiness poll
			// below is the authoritative completion signal.
			await evalJsonAsync<boolean>(
				obsidian,
				`(async () => {
					await app.plugins.disablePlugin(${jsLiteral(PLUGIN_ID)});
					void app.plugins.enablePlugin(${jsLiteral(PLUGIN_ID)}).catch((error) => {
						console.error("PodNotes E2E: restored enable failed", error);
					});
					return true;
				})()`,
			);
			await waitForPodNotesReady(obsidian);
			await evalJsonAsync<boolean>(
				obsidian,
				`(() => {
					for (const notice of document.querySelectorAll(".notice")) {
						const text = notice.textContent ?? "";
						if (
							text.includes("PodNotes data schema v3 requires a newer version of PodNotes.") ||
							(text.includes("Failed to load plugin") && text.includes("podnotes"))
						) {
							notice.remove();
						}
					}
					return true;
				})()`,
			);
			await obsidian.dev.resetDiagnostics().catch(() => undefined);
		}
	});

	test("keeps data.json when Obsidian reloads while an episode plays", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const audioPath = await seedAudio(obsidian, sandbox);
		const episode = createLocalEpisode("E2E Reload Episode", audioPath);
		await seedRuntimeData(plugin, sandbox, episode);
		await waitForPodNotesReady(obsidian);
		await openPodNotesView(obsidian);
		await invokePodNotesUri(obsidian, episode, 5);
		await waitForPlaybackState(
			obsidian,
			(state) =>
				state.hasPlayer &&
				state.title === episode.title &&
				state.isPlaying &&
				(state.currentTime ?? 0) > 6,
		);

		// The old window keeps answering until the reload replaces it, so wait for a
		// context without this marker.
		await obsidian.dev.evalJson(
			"(() => { window.__podnotesBeforeReload = true; return true; })()",
		);
		await obsidian.app.reload();
		await obsidian.waitFor(
			async () => {
				try {
					return await obsidian.dev.evalJson<boolean>(
						`!window.__podnotesBeforeReload && Boolean(app.plugins.plugins.${PLUGIN_ID}?.api)`,
					);
				} catch {
					return false;
				}
			},
			{ ...WAIT_OPTS, message: "Obsidian did not finish reloading." },
		);
		await waitForPodNotesReady(obsidian);

		const data = JSON.parse(await readFile(await plugin.dataPath(), "utf8")) as PodNotesData;
		expect(data.currentEpisode?.title).toBe(episode.title);
		expect(data.downloadedEpisodes?.[episode.podcastName]).toHaveLength(1);
	});

	test("leaves a data.json it cannot read unchanged and saves nothing", async () => {
		const { obsidian, plugin } = getContext();
		const original = await plugin.data<PodNotesData>().read();
		const dataPath = await plugin.dataPath();

		await plugin.disable();
		// The harness snapshots data.json on its first write and restores that copy
		// after the test, so write through it before truncating.
		await plugin.data<PodNotesData>().write(original);
		const text = await readFile(dataPath, "utf8");
		const truncated = text.slice(0, Math.floor(text.length / 2));
		await writeFile(dataPath, truncated);
		try {
			await plugin.enable();
			await waitForPodNotesReady(obsidian);
			const session = await evalJsonAsync<{ feeds: string[]; strictSave: string }>(
				obsidian,
				`(async () => {
					const podnotes = app.plugins.plugins.${PLUGIN_ID};
					podnotes.api.volume = 0.42;
					await podnotes.saveSettings();
					return {
						feeds: Object.keys(podnotes.settings.savedFeeds),
						strictSave: await podnotes.saveSettingsStrict().then(() => "saved", () => "refused"),
					};
				})()`,
			);
			await obsidian.sleep(500);

			expect(await readFile(dataPath, "utf8")).toBe(truncated);
			expect(session).toEqual({ feeds: [], strictSave: "refused" });
			expect(await obsidian.dev.notices()).toContainEqual(
				expect.objectContaining({
					message: expect.stringContaining(
						"PodNotes could not read .obsidian/plugins/podnotes/data.json",
					),
				}),
			);
		} finally {
			await plugin.data<PodNotesData>().write(original);
			await plugin.reload(RELOAD_OPTIONS);
			await evalJsonAsync<boolean>(
				obsidian,
				`(() => {
					for (const notice of document.querySelectorAll(".notice")) {
						if (notice.textContent?.includes("PodNotes could not read")) notice.remove();
					}
					return true;
				})()`,
			);
		}
	});
});

async function openMarkdownFile(
	obsidian: Parameters<typeof evalJsonAsync>[0],
	path: string,
): Promise<void> {
	const result = await evalJsonAsync<{
		activePath: string | null;
		error?: string;
		ok: boolean;
	}>(
		obsidian,
		`
		(async () => {
			const targetPath = ${jsLiteral(path)};
			let file = app.vault.getAbstractFileByPath(targetPath);
			if (!file) {
				const parentParts = targetPath.split("/").slice(0, -1);
				let current = "";
				for (const part of parentParts) {
					current = current ? current + "/" + part : part;
					if (!app.vault.getAbstractFileByPath(current)) {
						await app.vault.createFolder(current).catch(() => undefined);
					}
				}

				if (await app.vault.adapter.exists(targetPath)) {
					await app.vault.adapter.remove(targetPath);
				}

				file = await app.vault.create(targetPath, "");
			}

			if (!file) {
				return { ok: false, activePath: app.workspace.getActiveFile()?.path ?? null, error: "File not found." };
			}

			const leaf = app.workspace.getLeaf(true);
			await leaf.openFile(file);
			await app.workspace.revealLeaf(leaf);
			app.workspace.setActiveLeaf(leaf, { focus: true });

			return {
				ok: app.workspace.getActiveFile()?.path === targetPath,
				activePath: app.workspace.getActiveFile()?.path ?? null,
			};
		})()
	`,
	);

	if (!result.ok) {
		throw new Error(
			`Failed to open ${path}. Active file: ${result.activePath}. ${result.error ?? ""}`,
		);
	}
}

async function seedRuntimeData(
	plugin: PluginHandle,
	sandbox: SandboxApi,
	episode: LocalEpisode,
	options: {
		currentEpisode?: Episode;
		defaultPlaybackRate?: number;
		note?: { path: string; template: string };
		played?: { duration: number; time: number };
		timestampTemplate?: string;
		legacyData?: boolean;
		legacySecrets?: { openAI?: string; deepgram?: string };
	} = {},
): Promise<void> {
	const placeholderEpisode = createLocalEpisode(
		"E2E Placeholder Episode",
		sandbox.path("placeholder.mp3"),
	);
	const localEpisodes = [episode];

	if (!options.currentEpisode) {
		localEpisodes.push(placeholderEpisode);
	}

	await plugin.updateDataAndReload<PodNotesData>((data) => {
		if (options.legacyData) {
			delete data.schemaVersion;
			data.legacyExtension = { enabled: true };
			data.openAIApiKey = options.legacySecrets?.openAI;
			data.diarizationApiKey = options.legacySecrets?.deepgram;
		}
		data.currentEpisode = options.currentEpisode ?? placeholderEpisode;
		data.defaultPlaybackRate = options.defaultPlaybackRate ?? 1;
		data.defaultVolume = 1;
		data.downloadedEpisodes = {
			[episode.podcastName]: [toDownloadedEpisode(episode)],
		};
		data.favorites = createPlaylist("Favorites", "lucide-star", []);
		data.localFiles = createPlaylist("Local Files", "folder", localEpisodes);
		data.playedEpisodes = options.played
			? {
					[episodeKey(episode)]: {
						title: episode.title,
						podcastName: episode.podcastName,
						time: options.played.time,
						duration: options.played.duration,
						finished: true,
					},
				}
			: {};
		data.playlists = {};
		data.queue = createPlaylist("Queue", "list-ordered", []);
		data.timestamp = {
			template: options.timestampTemplate ?? "- {{time}}",
			offset: 0,
		};
		if (options.note) {
			data.note = options.note;
		}
	}, RELOAD_OPTIONS);
}

function createPlaylist(
	name: string,
	icon: "folder" | "list-ordered" | "lucide-star",
	episodes: Episode[],
) {
	return {
		icon,
		name,
		episodes,
		shouldEpisodeRemoveAfterPlay: name === "Queue",
		shouldRepeat: false,
	};
}

function toDownloadedEpisode(episode: LocalEpisode): DownloadedEpisode {
	return {
		...episode,
		filePath: episode.filePath ?? episode.streamUrl,
		size: 1,
	};
}

function episodeKey(episode: Episode): string {
	return `${episode.podcastName}::${episode.title}`;
}

async function chooseSettingOption(
	obsidian: Parameters<typeof evalJsonAsync>[0],
	settingName: string,
	label: string,
): Promise<void> {
	await evalJsonAsync<boolean>(
		obsidian,
		`(() => {
			const row = [...document.querySelectorAll(".modal.mod-settings .setting-item")].find(
				(candidate) => candidate.querySelector(".setting-item-name")?.textContent === ${jsLiteral(settingName)},
			);
			const select = row?.querySelector("select");
			const option = [...(select?.options ?? [])].find((each) => each.textContent === ${jsLiteral(label)});
			if (!select || !option) throw new Error(${jsLiteral(`No option ${label} in ${settingName}.`)});
			select.value = option.value;
			select.dispatchEvent(new Event("change", { bubbles: true }));
			return true;
		})()`,
	);
}

async function setPlayback(
	obsidian: { dev: { evalJson: <T>(code: string) => Promise<T> } },
	{ currentTime, paused }: { currentTime: number; paused: boolean },
): Promise<void> {
	await obsidian.dev.evalJson(`
		(() => {
			const api = app.plugins.plugins.${PLUGIN_ID}.api;
			api.currentTime = ${jsLiteral(currentTime)};
			if (${jsLiteral(paused)}) {
				api.stop();
			} else {
				api.start();
			}
			return true;
		})()
	`);
}

async function setVolume(
	obsidian: { dev: { evalJson: <T>(code: string) => Promise<T> } },
	value: number,
): Promise<void> {
	await obsidian.dev.evalJson(`
		(() => {
			app.plugins.plugins.${PLUGIN_ID}.api.volume = ${jsLiteral(value)};
			return true;
		})()
	`);
}

async function getLevels(obsidian: {
	dev: { evalJson: <T>(code: string) => Promise<T> };
}): Promise<{ api: [number, number]; audio: [number, number] | null }> {
	return await obsidian.dev.evalJson(`
		(() => {
			const api = app.plugins.plugins.${PLUGIN_ID}.api;
			const audio = document.querySelector("audio.podnotes-media");
			return {
				api: [api.volume, api.playbackRate],
				audio: audio ? [audio.volume, audio.playbackRate] : null,
			};
		})()
	`);
}

/** The rate as the API, the media element and the full player's rate pill show it. */
type PlaybackRates = {
	api: number | null;
	audio: number | null;
	pill: string | null;
	name: string | null;
};

async function waitForPlaybackRate(
	obsidian: {
		dev: { evalJson: <T>(code: string) => Promise<T> };
		sleep: (ms: number) => Promise<void>;
	},
	expected: number,
): Promise<PlaybackRates> {
	const startedAt = Date.now();
	let lastRate: PlaybackRates = { api: null, audio: null, pill: null, name: null };

	while (Date.now() - startedAt < WAIT_OPTS.timeoutMs) {
		lastRate = await obsidian.dev.evalJson<PlaybackRates>(`
			(() => {
				const audio = document.querySelector("audio.podnotes-media");
				const pill = document.querySelector(".pn-player button.pn-rate");
				return {
					api: app.plugins.plugins.${PLUGIN_ID}?.api?.playbackRate ?? null,
					audio: audio?.playbackRate ?? null,
					pill: pill?.textContent ?? null,
					name: pill?.getAttribute("aria-label") ?? null,
				};
			})()
		`);

		if (
			lastRate.api === expected &&
			lastRate.audio === expected &&
			lastRate.pill === `${expected}×` &&
			lastRate.name === `Playback speed ${expected}x`
		) {
			return lastRate;
		}

		await obsidian.sleep(WAIT_OPTS.intervalMs);
	}

	throw new Error(
		`Timed out waiting for playback rate ${expected}. Last rate: ${JSON.stringify(lastRate)}`,
	);
}

async function installMediaSessionRecorder(
	obsidian: Parameters<typeof evalJsonAsync>[0],
): Promise<void> {
	const result = await evalJsonAsync<{ error?: string; ok: boolean }>(
		obsidian,
		`
		(async () => {
			const mediaSession = navigator.mediaSession;
			if (!mediaSession?.setActionHandler) {
				return { ok: false, error: "Media Session API is unavailable." };
			}

			const original = mediaSession.setActionHandler.bind(mediaSession);
			const originalPosition = mediaSession.setPositionState.bind(mediaSession);
			const handlers = {};

			globalThis.__podnotesMediaSessionHandlers = handlers;
			globalThis.__podnotesMediaSessionPosition = null;
			globalThis.__podnotesOriginalSetActionHandler = original;
			globalThis.__podnotesOriginalSetPositionState = originalPosition;

			mediaSession.setActionHandler = (action, handler) => {
				const result = original(action, handler);
				handlers[action] = handler;
				return result;
			};
			mediaSession.setPositionState = (state) => {
				const result = originalPosition(state);
				globalThis.__podnotesMediaSessionPosition = state ?? null;
				return result;
			};

			await app.plugins.disablePlugin(${jsLiteral(PLUGIN_ID)});
			await app.plugins.enablePlugin(${jsLiteral(PLUGIN_ID)});

			return { ok: true };
		})()
	`,
	);

	if (!result.ok) {
		throw new Error(result.error ?? "Failed to install Media Session recorder.");
	}
}

async function restoreMediaSessionRecorder(
	obsidian: Parameters<typeof evalJsonAsync>[0],
): Promise<void> {
	await evalJsonAsync<boolean>(
		obsidian,
		`
		(() => {
			const original = globalThis.__podnotesOriginalSetActionHandler;
			const originalPosition = globalThis.__podnotesOriginalSetPositionState;
			if (navigator.mediaSession?.setActionHandler && original) {
				navigator.mediaSession.setActionHandler = original;
			}
			if (navigator.mediaSession?.setPositionState && originalPosition) {
				navigator.mediaSession.setPositionState = originalPosition;
			}
			delete globalThis.__podnotesMediaSessionHandlers;
			delete globalThis.__podnotesMediaSessionPosition;
			delete globalThis.__podnotesOriginalSetActionHandler;
			delete globalThis.__podnotesOriginalSetPositionState;
			return true;
		})()
	`,
	);
}

async function invokeRecordedMediaSessionAction(
	obsidian: Parameters<typeof evalJsonAsync>[0],
	action: string,
	details: { seekOffset?: number; seekTime?: number } = {},
): Promise<{ action: string; error?: string; ok: boolean }> {
	return await evalJsonAsync(
		obsidian,
		`
		(() => {
			const handlers = globalThis.__podnotesMediaSessionHandlers ?? {};
			const handler = handlers[${jsLiteral(action)}];

			if (typeof handler !== "function") {
				return {
					action: ${jsLiteral(action)},
					ok: false,
					error: "Media Session action handler was not registered.",
				};
			}

			handler({ ...${jsLiteral(details)}, action: ${jsLiteral(action)} });
			return { action: ${jsLiteral(action)}, ok: true };
		})()
	`,
	);
}

const MEDIA_SESSION_ACTIONS = [
	"nexttrack",
	"pause",
	"play",
	"previoustrack",
	"seekbackward",
	"seekforward",
	"seekto",
];

type MediaSessionView = {
	actions: string[];
	metadata: { title: string; artist: string; album: string } | null;
	playbackState: string;
	position: MediaPositionState | null;
};

async function getMediaSession(
	obsidian: Parameters<typeof evalJsonAsync>[0],
): Promise<MediaSessionView> {
	return await evalJsonAsync(
		obsidian,
		`
		(() => {
			const { metadata, playbackState } = navigator.mediaSession;
			const handlers = globalThis.__podnotesMediaSessionHandlers ?? {};
			return {
				actions: Object.keys(handlers).filter((action) => typeof handlers[action] === "function").sort(),
				metadata: metadata && { title: metadata.title, artist: metadata.artist, album: metadata.album },
				playbackState,
				position: globalThis.__podnotesMediaSessionPosition ?? null,
			};
		})()
	`,
	);
}

async function waitForMediaSession(
	obsidian: Parameters<typeof evalJsonAsync>[0] & { sleep: (ms: number) => Promise<void> },
	predicate: (session: MediaSessionView) => boolean,
): Promise<MediaSessionView> {
	const startedAt = Date.now();
	let last: MediaSessionView | null = null;
	while (Date.now() - startedAt < WAIT_OPTS.timeoutMs) {
		last = await getMediaSession(obsidian);
		if (predicate(last)) return last;
		await obsidian.sleep(WAIT_OPTS.intervalMs);
	}
	throw new Error(`Timed out waiting for the Media Session. Last: ${JSON.stringify(last)}`);
}

async function getVolume(obsidian: {
	dev: { evalJson: <T>(code: string) => Promise<T> };
}): Promise<number> {
	return await obsidian.dev.evalJson<number>(`
		app.plugins.plugins.${PLUGIN_ID}.api.volume
	`);
}

function expectedTimestampLink(
	label: string,
	episode: LocalEpisode,
	time: number,
	endTime?: number,
): string {
	// Use the production encoder so this helper can never drift from the real wire format.
	const uri = encodePodnotesURI(episode, episode.filePath ?? episode.streamUrl, time, endTime);

	return `[${label}](${uri.href})`;
}
