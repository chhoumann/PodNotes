import { describe, expect, onTestFinished, test } from "vitest";
import {
	createLocalEpisode,
	createPodNotesE2EHarness,
	evalJsonAsync,
	getPlaybackState,
	invokePodNotesUri,
	openPodNotesView,
	type PodNotesData,
	seedAudio,
	waitForPlaybackState,
} from "./harness";
import { closeSettings, openPodNotesSettings } from "./journey/actions";
import { startFixtureServer } from "./journey/fixtures";
import { jsLiteral, PLUGIN_ID, RELOAD_OPTIONS, WAIT_OPTS, waitForPodNotesReady } from "./runtime";
import {
	expectedTimestampLink,
	openMarkdownFile,
	seedRuntimeData,
	setPlayback,
	setVolume,
} from "./runtime-library";

const getContext = createPodNotesE2EHarness("media-controls-runtime");

describe("PodNotes media controls", () => {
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
});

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
