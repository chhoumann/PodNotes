import { readFile, writeFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import {
	createLocalEpisode,
	createPodNotesE2EHarness,
	invokePodNotesUri,
	type PodNotesData,
	seedAudio,
	waitForPlaybackState,
	evalJsonAsync,
	openPodNotesView,
} from "./harness";
import { jsLiteral, PLUGIN_ID, RELOAD_OPTIONS, WAIT_OPTS, waitForPodNotesReady } from "./runtime";
import { seedRuntimeData, setVolume } from "./runtime-library";

const getContext = createPodNotesE2EHarness("data-file-runtime");

describe("PodNotes data file", () => {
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
