import { describe, expect, test } from "vitest";
import {
	createLocalEpisode,
	createPodNotesE2EHarness,
	invokePodNotesUri,
	seedAudio,
	waitForPlaybackState,
	evalJsonAsync,
	openPodNotesView,
} from "./harness";
import { jsLiteral, PLUGIN_ID, VIEW_TYPE, WAIT_OPTS, waitForPodNotesReady } from "./runtime";
import {
	expectedTimestampLink,
	openMarkdownFile,
	seedRuntimeData,
	setPlayback,
} from "./runtime-library";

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
});
