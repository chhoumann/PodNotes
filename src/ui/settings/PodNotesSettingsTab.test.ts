// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { within } from "@testing-library/svelte";
import { derived, get, readable } from "svelte/store";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import * as obsidian from "obsidian";

import { DEFAULT_SETTINGS } from "src/constants";
import { API } from "src/API/API";
import PodNotes from "src/main";
import { decodePodNotesData } from "src/persistence/podNotesData";
import { PlayerController } from "src/player/PlayerController";
import { FeedUrlRepository } from "src/services/FeedUrlRepository";
import { catalogs } from "src/services/transcription";
import type { IPodNotesSettings } from "src/types/IPodNotesSettings";
import { PodNotesSettingsTab } from "./PodNotesSettingsTab";
import { attachDataFileWriter, dataFileText } from "../../../tests/mocks/dataFileWriter";
import { FakeDocument } from "../../../tests/mocks/fakeMedia";
import { fakeQuickAdd, unusableQuickAdd } from "../../../tests/mocks/quickAdd";
import { providerMock } from "../../../tests/mocks/providerRequestUrl";

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<typeof import("obsidian")>()),
	requestUrl: (await import("../../../tests/mocks/providerRequestUrl")).providerRequestUrl,
}));

const openTabs = new Set<PodNotesSettingsTab>();

function close(tab: PodNotesSettingsTab): void {
	(tab as unknown as { close(): void }).close();
}

afterEach(() => {
	for (const tab of openTabs) {
		close(tab);
		tab.containerEl.remove();
	}
	openTabs.clear();
	providerMock.mockReset();
	catalogs.set(new Map());
	vi.useRealTimers();
	vi.restoreAllMocks();
});

/** The typing pause runs on fake time. Saves settle on real time. */
const fakeTypingTime = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

/** Lets the saves already asked for finish without asking for one. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

function open(saved: Partial<IPodNotesSettings> = {}) {
	const settings = { ...structuredClone(DEFAULT_SETTINGS), ...structuredClone(saved) };
	let disk: Record<string, unknown> = { ...structuredClone(settings), schemaVersion: 2 };
	let writes = 0;
	const plugin = Object.create(PodNotes.prototype) as PodNotes;
	Object.assign(plugin, {
		settings,
		feeds: readable(new Map()),
		credentials: {
			storeValues: vi.fn(() => ({})),
			status: () => "unset",
			exportValues: vi.fn(() => ({ openAI: "sk-device" })),
		},
		feedUrls: new FeedUrlRepository(new obsidian.SecretStorage()),
		isReady: true,
		persistenceUnknownFields: {},
		manifest: { dir: ".obsidian/plugins/podnotes", version: "3.0.0" },
		app: {
			secretStorage: new obsidian.SecretStorage(),
			plugins: unusableQuickAdd("Install").plugins,
			setting: { openTabById: vi.fn() },
			vault: {
				adapter: {
					exists: vi.fn().mockResolvedValue(true),
					read: vi.fn(async () => dataFileText(disk)),
				},
				getAbstractFileByPath: () => null,
				create: vi.fn().mockResolvedValue(undefined),
			},
		},
		loadData: vi.fn(async () => structuredClone(disk)),
		saveData: async (snapshot: Record<string, unknown>) => {
			writes++;
			disk = structuredClone(snapshot);
		},
	});
	attachDataFileWriter(plugin);
	plugin.player = new PlayerController(new FakeDocument().asPlayerDocument(), plugin);
	plugin.api = new API(plugin);
	const tab = new PodNotesSettingsTab(plugin.app as never, plugin);
	tab.display();
	document.body.append(tab.containerEl);
	openTabs.add(tab);

	const row = (name: string) => {
		const found = [...tab.containerEl.querySelectorAll(".setting-item")].find(
			(setting) => setting.querySelector(".setting-item-name")?.textContent === name,
		);
		if (!(found instanceof HTMLElement)) throw new Error(`No row named ${name}`);
		return found;
	};
	const control = <T extends Element>(name: string, selector: string) =>
		row(name).querySelector(".setting-item-control")!.querySelector(selector) as T;
	return {
		plugin,
		tab,
		row,
		field: (name: string) =>
			control<HTMLInputElement | HTMLTextAreaElement>(name, "input, textarea"),
		select: (name: string) => control<HTMLSelectElement>(name, "select"),
		toggle: (name: string) => control<HTMLInputElement>(name, "input[type=checkbox]"),
		sync: async (change: Partial<IPodNotesSettings>) => {
			disk = { ...disk, ...structuredClone(change) };
			await plugin.onExternalSettingsChange();
		},
		writes: async () => {
			await settled();
			return writes;
		},
		disk: async () => {
			await settled();
			return disk as unknown as IPodNotesSettings;
		},
	};
}

function type(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
	for (const character of text) {
		field.value += character;
		field.dispatchEvent(new Event("input"));
	}
}

function retype(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
	enter(field, "");
	type(field, text);
}

/** Pastes `text` over the field, as a number field needs: it drops a lone "-". */
function enter(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
	field.value = text;
	field.dispatchEvent(new Event("input"));
}

const complete = (field: Element) => field.dispatchEvent(new Event("change"));

const pressEnter = (field: Element) =>
	field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

function choose(select: HTMLSelectElement, value: string): void {
	select.value = value;
	select.dispatchEvent(new Event("change"));
}

describe("sections", () => {
	test("each SPEC section lists its own rows, in order, and nothing removed", () => {
		const { tab } = open();

		expect(
			tab
				.getSettingDefinitions()
				.map(({ heading, items }) => [
					heading,
					items?.map((item) => ("name" in item ? item.name : "")),
				]),
		).toEqual([
			[
				"Playback",
				[
					"Skip back (s)",
					"Skip forward (s)",
					"Default speed",
					"Queue episodes I switch away from",
				],
			],
			["Headset and lock screen", ["Previous track", "Next track"]],
			[
				"Notes",
				[
					"Timestamp template",
					"Timestamp offset (s)",
					"QuickAdd choice",
					"Episode note path",
					"Episode note template",
					"Podcast note path",
					"Podcast note template",
				],
			],
			[
				"Transcripts",
				[
					"Transcription provider",
					"Server address",
					"OpenAI API key",
					"Deepgram API key",
					"ElevenLabs API key",
					"OpenRouter API key",
					"OpenAI-compatible server API key",
					"Model",
					"Server model",
					"Speaker labels",
					"Speaker label format",
					"Transcript paragraph length",
					"Transcript path",
					"Transcript template",
				],
			],
			["Downloads", ["Download path"]],
			["Library", ["Import OPML", "Export OPML", "Latest episodes per podcast"]],
			["Import and export", ["Import settings", "Include API keys", "Export settings"]],
		]);
	});

	test("each field is named after its row where it takes focus, without an aria-label Obsidian would show as a tooltip", () => {
		const { plugin, tab } = open();
		Object.assign(plugin.app, { plugins: fakeQuickAdd().plugins });
		tab.display();
		const fields = [
			...tab.containerEl.querySelectorAll<HTMLElement>(
				'.setting-item-control :is(input:not([tabindex="-1"]), select, textarea, [tabindex="0"], button[aria-labelledby])',
			),
		].filter(
			(field) =>
				field.style.display !== "none" &&
				field.closest<HTMLElement>(".setting-item")?.style.display !== "none",
		);
		const rowOf = (field: Element) =>
			field.closest(".setting-item")?.querySelector(".setting-item-name")?.textContent;

		expect(fields.map(rowOf)).toEqual([
			"Skip back (s)",
			"Skip forward (s)",
			"Default speed",
			"Queue episodes I switch away from",
			"Previous track",
			"Next track",
			"Timestamp template",
			"Timestamp offset (s)",
			"QuickAdd choice",
			"QuickAdd choice",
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
		for (const field of fields) {
			expect(field).toHaveAccessibleName(
				field.matches("button") ? `${field.textContent} ${rowOf(field)}` : rowOf(field),
			);
			expect(field).not.toHaveAttribute("aria-label");
		}
	});

	test("an API key's button keeps its own words and adds its row's name", () => {
		const { plugin, tab, row, select } = open({
			transcript: { ...DEFAULT_SETTINGS.transcript, provider: "openai" },
			openAISecretId: "podnotes-openai-api-key",
		});
		plugin.app.secretStorage.setSecret("podnotes-openai-api-key", "sk-test");
		tab.display();

		expect(row("OpenAI API key").querySelector("button")).toHaveAccessibleName(
			"Change OpenAI API key",
		);

		choose(select("Transcription provider"), "deepgram");
		expect(row("Deepgram API key").querySelector("button")).toHaveAccessibleName(
			"Link... Deepgram API key",
		);
	});
});

describe("Transcripts", () => {
	const transcript = (chosen: Partial<IPodNotesSettings["transcript"]>) => ({
		transcript: { ...DEFAULT_SETTINGS.transcript, ...chosen },
	});
	const withSpeakerLabels = (enabled: boolean) => ({
		diarization: { ...DEFAULT_SETTINGS.transcript.diarization, enabled },
	});
	/** The tab with its controls as a user finds them: by role and by the name of their row. */
	const openTranscripts = (saved?: Partial<IPodNotesSettings>) => {
		const opened = open(saved);
		const ui = within(opened.tab.containerEl);
		const dropdown = (name: string) => ui.getByRole<HTMLSelectElement>("combobox", { name });
		return {
			...opened,
			ui,
			provider: () => dropdown("Transcription provider"),
			model: () => dropdown("Model"),
			speakerLabels: () =>
				ui.getByRole<HTMLInputElement>("checkbox", { name: "Speaker labels" }),
			labelFormat: () => ui.queryByRole("textbox", { name: "Speaker label format" }),
			/** The buttons of the API key rows on screen, by their names. */
			keyButtons: () =>
				ui
					.queryAllByRole("button", { name: / API key$/ })
					.map((button) => `${button.textContent} ${rowName(button)}`),
		};
	};
	const rowName = (control: Element) =>
		control.closest(".setting-item")?.querySelector(".setting-item-name")?.textContent;
	const options = (select: HTMLSelectElement) =>
		[...select.options].map(({ value, text }) => [value, text]);

	test("a new install is on ElevenLabs Scribe v3 with speaker labels on", () => {
		const { provider, model, speakerLabels, labelFormat, keyButtons } = openTranscripts();

		expect(provider()).toHaveDisplayValue("ElevenLabs");
		expect(keyButtons()).toEqual(["Link... ElevenLabs API key"]);
		expect(options(model())).toEqual([
			["", "Recommended (Scribe v3)"],
			["scribe_v3", "Scribe v3"],
		]);
		expect(model()).toHaveDisplayValue("Recommended (Scribe v3)");
		expect(speakerLabels()).toBeChecked();
		expect(speakerLabels()).toBeEnabled();
		expect(labelFormat()).toBeVisible();
	});

	test("offers each provider and shows the API key row of the one chosen, keeping the other keys", async () => {
		const { provider, keyButtons, disk } = openTranscripts({
			...transcript({ provider: "openai" }),
			openAISecretId: "podnotes-openai-api-key",
		});

		expect(options(provider())).toEqual([
			["elevenlabs", "ElevenLabs"],
			["deepgram", "Deepgram"],
			["openrouter", "OpenRouter"],
			["openai", "OpenAI"],
			["openai-compatible", "OpenAI-compatible server"],
		]);
		expect(provider()).toHaveDisplayValue("OpenAI");
		expect(keyButtons()).toEqual(["Link... OpenAI API key"]);

		choose(provider(), "deepgram");

		expect(keyButtons()).toEqual(["Link... Deepgram API key"]);
		expect(await disk()).toMatchObject({
			transcript: { provider: "deepgram" },
			openAISecretId: "podnotes-openai-api-key",
		});
	});

	test("Model offers the recommended model and each of the provider's, and saves the one chosen", async () => {
		const { model, disk } = openTranscripts(transcript({ provider: "openai" }));

		expect(options(model())).toEqual([
			["", "Recommended (GPT Transcribe)"],
			["gpt-transcribe", "GPT Transcribe"],
		]);
		expect(model()).toHaveDisplayValue("Recommended (GPT Transcribe)");

		choose(model(), "gpt-transcribe");

		expect((await disk()).transcript.model).toBe("gpt-transcribe");
	});

	test("another provider brings its own models, on the recommended one", async () => {
		const { provider, model, disk } = openTranscripts(
			transcript({ provider: "openai", model: "gpt-transcribe" }),
		);

		choose(provider(), "deepgram");

		expect(options(model())).toEqual([
			["", "Recommended (Nova-3)"],
			["nova-3", "Nova-3"],
		]);
		expect(model()).toHaveDisplayValue("Recommended (Nova-3)");
		expect((await disk()).transcript).toMatchObject({ provider: "deepgram", model: "" });
	});

	test("Speaker labels can only be turned off for a model without them, and the row says why", async () => {
		const { ui, provider, speakerLabels, disk } = openTranscripts(
			transcript({ provider: "openai", ...withSpeakerLabels(true) }),
		);
		const reason = "GPT Transcribe does not label speakers.";

		expect(speakerLabels()).toBeChecked();
		expect(speakerLabels()).toBeEnabled();
		expect(ui.getByText(reason)).toBeVisible();

		speakerLabels().click();

		expect(speakerLabels()).not.toBeChecked();
		expect(speakerLabels()).toBeDisabled();
		expect((await disk()).transcript.diarization.enabled).toBe(false);

		choose(provider(), "deepgram");

		expect(speakerLabels()).toBeEnabled();
		expect(ui.queryByText(reason)).toBeNull();
	});

	test("Speaker labels saves the choice, and Speaker label format shows only while they are on", async () => {
		const { speakerLabels, labelFormat, disk } = openTranscripts(
			transcript({ provider: "deepgram", ...withSpeakerLabels(false) }),
		);
		expect(labelFormat()).toBeNull();

		speakerLabels().click();

		expect(labelFormat()).toBeVisible();
		expect((await disk()).transcript.diarization.enabled).toBe(true);

		speakerLabels().click();

		expect(labelFormat()).toBeNull();
		expect((await disk()).transcript.diarization.enabled).toBe(false);
	});

	test("a provider this version does not have stays selected under its stored name, with no key or model row", async () => {
		const { ui, provider, keyButtons, writes } = openTranscripts(
			transcript({ provider: "assemblyai", model: "universal-3-6-pro" }),
		);

		expect(provider()).toHaveDisplayValue("assemblyai");
		expect(keyButtons()).toEqual([]);
		expect(ui.queryByRole("combobox", { name: "Model" })).toBeNull();
		expect(await writes()).toBe(0);
	});

	test("a model this version does not have stays selected under its stored name", async () => {
		const { model, writes } = openTranscripts(
			transcript({ provider: "deepgram", model: "nova-9" }),
		);

		expect(options(model())).toEqual([
			["", "Recommended (Nova-3)"],
			["nova-3", "Nova-3"],
			["nova-9", "nova-9"],
		]);
		expect(model()).toHaveDisplayValue("nova-9");
		expect(await writes()).toBe(0);
	});

	test("Transcript paragraph length offers all four presets, defaults to 30-60s, and saves changes", async () => {
		const { ui, row, disk } = openTranscripts(
			transcript({ provider: "openai", ...withSpeakerLabels(false) }),
		);
		const paragraphLength = ui.getByRole<HTMLSelectElement>("combobox", {
			name: "Transcript paragraph length",
		});

		expect(paragraphLength).toBeVisible();
		expect(options(paragraphLength)).toEqual([
			["default", "Default (~30-60s)"],
			["short", "Short (~8-20s)"],
			["sentences", "Sentences (~5-30s)"],
			["per-segment", "Per segment"],
		]);
		expect(paragraphLength).toHaveDisplayValue("Default (~30-60s)");
		expect(row("Transcript paragraph length")).toHaveTextContent(
			"How cues are grouped when saving new transcript notes. Shorter paragraphs give finer Follow and click-to-jump in the Transcript panel.",
		);

		choose(paragraphLength, "short");
		expect((await disk()).transcript.paragraphLength).toBe("short");

		choose(paragraphLength, "per-segment");
		expect((await disk()).transcript.paragraphLength).toBe("per-segment");
	});

	describe("OpenRouter", () => {
		const CATALOG = "https://openrouter.ai/api/v1/models?output_modalities=transcription";
		/** Answers OpenRouter's catalog, listing each model with its end date or null. */
		const listing = (models: Record<string, string | null>) =>
			providerMock.mockImplementation(async (request) =>
				request.url === CATALOG
					? Response.json({
							data: Object.entries(models).map(([id, expiration_date]) => ({
								id,
								expiration_date,
							})),
						})
					: new Response("", { status: 404 }),
			);

		test("choosing it shows its API key row and its five models, Grok STT 2.0 recommended", async () => {
			const { provider, model, keyButtons, disk } = openTranscripts();

			choose(provider(), "openrouter");

			expect(keyButtons()).toEqual(["Link... OpenRouter API key"]);
			await settled();
			expect(options(model())).toEqual([
				["", "Recommended (Grok STT 2.0)"],
				["x-ai/grok-stt-2.0", "Grok STT 2.0"],
				["elevenlabs/scribe-v3", "ElevenLabs Scribe v3"],
				["microsoft/mai-transcribe-2.5", "MAI-Transcribe 2.5"],
				["mistralai/voxtral-mini-transcribe-3-1", "Voxtral Mini Transcribe 3.1"],
				["qwen/qwen3-asr-1.7b", "Qwen3 ASR 1.7B"],
			]);
			expect(model()).toHaveDisplayValue("Recommended (Grok STT 2.0)");
			expect((await disk()).transcript).toMatchObject({ provider: "openrouter", model: "" });
		});

		test.each([
			["mistralai/voxtral-mini-transcribe-3-1", "Voxtral Mini Transcribe 3.1"],
			["qwen/qwen3-asr-1.7b", "Qwen3 ASR 1.7B"],
		])(
			"choosing %s says Speaker labels are not available, and choosing Grok STT 2.0 again lifts that",
			async (id, label) => {
				const { ui, model, speakerLabels } = openTranscripts(
					transcript({ provider: "openrouter", ...withSpeakerLabels(true) }),
				);
				const reason = `${label} does not label speakers.`;
				await settled();

				choose(model(), id);

				expect(ui.getByText(reason)).toBeVisible();
				expect(speakerLabels()).toBeChecked();
				expect(speakerLabels()).toBeEnabled();

				choose(model(), "x-ai/grok-stt-2.0");

				expect(ui.queryByText(reason)).toBeNull();
			},
		);

		test("the catalog read as the row draws leaves out a model it does not list and dates one that ends", async () => {
			listing({ "x-ai/grok-stt-2.0": "2099-01-31", "microsoft/mai-transcribe-2.5": null });
			const { model } = openTranscripts(transcript({ provider: "openrouter" }));

			await settled();

			expect(options(model())).toEqual([
				["", "Recommended (Grok STT 2.0, ends 2099-01-31)"],
				["x-ai/grok-stt-2.0", "Grok STT 2.0, ends 2099-01-31"],
				["microsoft/mai-transcribe-2.5", "MAI-Transcribe 2.5"],
			]);
		});

		test("a chosen model the catalog no longer lists stays selected, marked as no longer offered", async () => {
			listing({ "x-ai/grok-stt-2.0": null, "microsoft/mai-transcribe-2.5": null });
			const { model, writes } = openTranscripts(
				transcript({ provider: "openrouter", model: "elevenlabs/scribe-v3" }),
			);

			await settled();

			expect(model()).toHaveDisplayValue("ElevenLabs Scribe v3, no longer offered");
			expect(await writes()).toBe(0);
		});
	});

	describe("OpenAI-compatible server", () => {
		/** The names of the rows on screen from the Transcripts heading to the next, in order. */
		const shownRows = (container: HTMLElement) => {
			const rows = [...container.querySelectorAll<HTMLElement>(".setting-item")];
			const start = rows.findIndex((row) => row.textContent === "Transcripts") + 1;
			const end = rows.findIndex(
				(row, index) => index >= start && row.classList.contains("setting-item-heading"),
			);
			return rows
				.slice(start, end)
				.filter((row) => row.style.display !== "none")
				.map((row) => row.querySelector(".setting-item-name")?.textContent);
		};
		const textbox = (ui: ReturnType<typeof openTranscripts>["ui"], name: string) =>
			ui.queryByRole<HTMLInputElement>("textbox", { name });

		test("choosing it shows its address, optional key and model text rows, and saves what is typed", async () => {
			fakeTypingTime();
			try {
				const { ui, provider, keyButtons, disk } = openTranscripts();
				expect(textbox(ui, "Server address")).toBeNull();
				expect(textbox(ui, "Server model")).toBeNull();

				choose(provider(), "openai-compatible");

				expect(textbox(ui, "Server address")).toHaveAttribute(
					"placeholder",
					"http://localhost:8000/v1",
				);
				expect(keyButtons()).toEqual(["Link... OpenAI-compatible server API key"]);
				expect(ui.queryByRole("combobox", { name: "Model" })).toBeNull();
				type(textbox(ui, "Server address")!, "http://localhost:8000/v1");
				type(textbox(ui, "Server model")!, "whisper-large-v3-turbo");
				vi.advanceTimersByTime(500);

				expect((await disk()).transcript).toMatchObject({
					provider: "openai-compatible",
					serverUrl: "http://localhost:8000/v1",
					model: "whisper-large-v3-turbo",
				});

				choose(provider(), "openai");

				expect(textbox(ui, "Server address")).toBeNull();
				expect(textbox(ui, "Server model")).toBeNull();
				expect(ui.getByRole("combobox", { name: "Model" })).toBeVisible();
			} finally {
				vi.useRealTimers();
			}
		});

		test("its rows come in order: provider, address, key, model, then the shared rows", () => {
			const { tab } = openTranscripts(transcript({ provider: "openai-compatible" }));

			expect(shownRows(tab.containerEl)).toEqual([
				"Transcription provider",
				"Server address",
				"OpenAI-compatible server API key",
				"Server model",
				"Speaker labels",
				"Speaker label format",
				"Transcript paragraph length",
				"Transcript path",
				"Transcript template",
			]);
		});

		test("an address without http:// or https://, or with a user name, says so under the field", () => {
			const { ui } = openTranscripts(transcript({ provider: "openai-compatible" }));
			const address = textbox(ui, "Server address")!;
			const error = () =>
				address.closest(".setting-item")?.querySelector(".setting-item-error")?.textContent;

			enter(address, "localhost:8000/v1");
			expect(error()).toBe(
				"The address must start with http:// or https:// and hold no user name or password.",
			);

			enter(address, "http://user:secret@localhost:8000/v1");
			expect(error()).toBe(
				"The address must start with http:// or https:// and hold no user name or password.",
			);

			enter(address, "http://localhost:8000/v1");
			expect(error()).toBeUndefined();
		});

		test("Speaker labels can only be turned off, as for any model without them", () => {
			const { ui, speakerLabels } = openTranscripts(
				transcript({ provider: "openai-compatible", ...withSpeakerLabels(false) }),
			);

			expect(speakerLabels()).not.toBeChecked();
			expect(speakerLabels()).toBeDisabled();
			expect(ui.getByText("OpenAI-compatible server does not label speakers.")).toBeVisible();
		});
	});
});

describe("text fields", () => {
	test("the timestamp preview follows a completed offset change", () => {
		const { plugin, tab, row, field } = open();
		plugin.player.restore({
			title: "Episode",
			podcastName: "Show",
			streamUrl: "https://example.com/audio.mp3",
			url: "",
			description: "",
			content: "",
		});
		plugin.player.seek(95);
		tab.update();
		enter(field("Timestamp template"), "{{time}}");
		complete(field("Timestamp template"));
		const preview = () =>
			row("Timestamp template").querySelector(".setting-item-description")?.textContent;
		expect(preview()).toBe("00:01:35");

		enter(field("Timestamp offset (s)"), "3");
		complete(field("Timestamp offset (s)"));

		expect(preview()).toBe("00:01:32");
	});

	test("unloads the timestamp preview component when the preview updates and when Settings closes", () => {
		const { plugin, tab, field } = open();
		const rendered: obsidian.Component[] = [];
		const renderSpy = vi
			.spyOn(obsidian.MarkdownRenderer, "render")
			.mockImplementation(async (_app, markdown, el, _path, component) => {
				rendered.push(component);
				el.textContent = markdown;
			});
		onTestFinished(() => renderSpy.mockRestore());

		plugin.player.restore({
			title: "Episode",
			podcastName: "Show",
			streamUrl: "https://example.com/audio.mp3",
			url: "",
			description: "",
			content: "",
		});
		plugin.player.seek(95);
		tab.update();
		enter(field("Timestamp template"), "{{time}}");
		expect(rendered.length).toBeGreaterThanOrEqual(1);
		const first = rendered.at(-1)!;
		const unloadFirst = vi.spyOn(first, "unload");

		enter(field("Timestamp template"), "{{time}}s");
		expect(unloadFirst).toHaveBeenCalledTimes(1);
		const second = rendered.at(-1)!;
		expect(second).not.toBe(first);
		const unloadSecond = vi.spyOn(second, "unload");

		close(tab);
		expect(unloadSecond).toHaveBeenCalledTimes(1);
	});

	test("each keystroke applies at once; the save waits for 500 ms without one and tells an open view", async () => {
		fakeTypingTime();
		const { plugin, field, writes, disk } = open();
		const paths: string[] = [];
		const stop = derived(plugin.library.settings, ($settings) => $settings.note.path).subscribe(
			(path) => paths.push(path),
		);
		const path = field("Episode note path");

		try {
			enter(path, "");
			for (const character of "UI3/My podcast note.md") {
				vi.advanceTimersByTime(499);
				type(path, character);
				expect(plugin.settings.note.path).toBe(path.value);
			}
			vi.advanceTimersByTime(499);
			expect(await writes()).toBe(0);

			vi.advanceTimersByTime(1);
			expect(await writes()).toBe(1);
			expect((await disk()).note.path).toBe("UI3/My podcast note.md");

			complete(path);
			expect(await writes()).toBe(1);
			expect(paths).toEqual([DEFAULT_SETTINGS.note.path, "UI3/My podcast note.md"]);
		} finally {
			stop();
		}
	});

	test("completing an edit saves it at once and drops its pending save", async () => {
		fakeTypingTime();
		const { plugin, field, writes, disk } = open();
		const template = field("Episode note template");

		type(template, "\nmore");
		expect(plugin.settings.note.template).toBe(`${DEFAULT_SETTINGS.note.template}\nmore`);
		complete(template);

		expect(await writes()).toBe(1);
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(1_000);
		expect(await writes()).toBe(1);
		expect((await disk()).note.template).toBe(`${DEFAULT_SETTINGS.note.template}\nmore`);
	});

	test("blur saves a return to the original text even without a change event", async () => {
		fakeTypingTime();
		const { field, writes, disk } = open();
		const path = field("Episode note path");
		type(path, "x");
		vi.advanceTimersByTime(500);
		expect(await writes()).toBe(1);

		enter(path, DEFAULT_SETTINGS.note.path);
		path.dispatchEvent(new Event("blur"));

		expect(await writes()).toBe(2);
		expect((await disk()).note.path).toBe(DEFAULT_SETTINGS.note.path);
		vi.advanceTimersByTime(500);
		expect(await writes()).toBe(2);
	});

	test("a sync after the pause's save wins over the field when the edit completes", async () => {
		fakeTypingTime();
		const { plugin, field, sync, writes, disk } = open();
		const path = field("Episode note path");

		type(path, "x");
		vi.advanceTimersByTime(500);
		expect(await writes()).toBe(1);
		await sync({ note: { ...DEFAULT_SETTINGS.note, path: "Synced/{{title}}.md" } });
		complete(path);

		expect(await writes()).toBe(1);
		expect([plugin.settings.note.path, path.value]).toEqual([
			"Synced/{{title}}.md",
			"Synced/{{title}}.md",
		]);
		expect((await disk()).note.path).toBe("Synced/{{title}}.md");
	});

	test.each(["Episode note path", "Episode note template"])(
		"a settings refresh keeps the focused %s text and selection until completion",
		async (name) => {
			fakeTypingTime();
			const { tab, field, sync, writes, disk } = open();
			const input = field(name);
			input.focus();
			enter(input, "Local");
			input.setSelectionRange(1, 4, "backward");
			vi.advanceTimersByTime(500);
			expect(await writes()).toBe(1);

			await sync({ note: { path: "Remote path", template: "Remote template" } });
			tab.update();

			expect(field(name).value).toBe("Local");
			expect([
				field(name).selectionStart,
				field(name).selectionEnd,
				field(name).selectionDirection,
			]).toEqual([1, 4, "backward"]);
			complete(field(name));
			expect(field(name).value).toBe(
				name === "Episode note path" ? "Remote path" : "Remote template",
			);
			expect((await disk()).note).toEqual({
				path: "Remote path",
				template: "Remote template",
			});
			expect(await writes()).toBe(1);
		},
	);

	test("a refresh keeps a focused number without trying to restore a text selection", async () => {
		fakeTypingTime();
		const { tab, field, sync, writes, disk } = open();
		const input = field("Skip back (s)");
		input.focus();
		enter(input, "7");
		vi.advanceTimersByTime(500);
		expect(await writes()).toBe(1);
		await sync({ skipBackwardLength: 15 });
		tab.update();

		expect(field("Skip back (s)").value).toBe("7");
		expect(field("Skip back (s)").selectionStart).toBeNull();
		complete(field("Skip back (s)"));
		expect(field("Skip back (s)").value).toBe("15");
		expect((await disk()).skipBackwardLength).toBe(15);
		expect(await writes()).toBe(1);
	});

	test.each(["Episode note path", "Episode note template"])(
		"typing in %s after a synced refresh saves the new edit on completion",
		async (name) => {
			fakeTypingTime();
			const { tab, field, sync, writes, disk } = open();
			field(name).focus();
			enter(field(name), "Local");
			vi.advanceTimersByTime(500);
			expect(await writes()).toBe(1);
			await sync({ note: { path: "Remote path", template: "Remote template" } });
			tab.update();

			enter(field(name), "Continued");
			if (name === "Episode note path") pressEnter(field(name));
			else field(name).dispatchEvent(new Event("blur"));

			expect(await writes()).toBe(2);
			expect((await disk()).note).toEqual(
				name === "Episode note path"
					? { path: "Continued", template: "Remote template" }
					: { path: "Remote path", template: "Continued" },
			);
		},
	);

	test("Enter completes a one-line edit; in a template it is a new line", async () => {
		fakeTypingTime();
		const { field, writes, disk } = open();
		const path = field("Episode note path");
		const template = field("Episode note template");

		type(path, "x");
		pressEnter(path);
		expect(await writes()).toBe(1);
		expect((await disk()).note.path).toBe(`${DEFAULT_SETTINGS.note.path}x`);

		type(template, "\n");
		pressEnter(template);
		expect(await writes()).toBe(1);
		vi.advanceTimersByTime(500);
		expect(await writes()).toBe(2);
	});

	test("an edit in progress saves once when Settings closes", async () => {
		const { tab, field, writes, disk } = open();

		type(field("Timestamp template"), "at ");
		close(tab);

		expect(await writes()).toBe(1);
		expect((await disk()).timestamp.template).toBe(`${DEFAULT_SETTINGS.timestamp.template}at `);
	});

	test("an edit in progress saves once when its window unloads without closing the rows", async () => {
		const { tab, field, writes, disk } = open();

		type(field("Transcript path"), "x");
		window.dispatchEvent(new Event("pagehide"));

		expect(await writes()).toBe(1);
		expect((await disk()).transcript.path).toBe(`${DEFAULT_SETTINGS.transcript.path}x`);
		tab.hide();
		expect(await writes()).toBe(1);
	});

	test("an edit in progress saves once when the app goes to the background", async () => {
		const { field, writes, disk } = open();
		const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");

		type(field("Download path"), "/x");
		document.dispatchEvent(new Event("visibilitychange"));

		expect(await writes()).toBe(1);
		expect((await disk()).download.path).toBe(`${DEFAULT_SETTINGS.download.path}/x`);
		visibility.mockReturnValue("visible");
		complete(field("Download path"));
		expect(await writes()).toBe(1);
	});

	test("a field nobody edited never puts back the value it showed", async () => {
		const { plugin, tab, sync, writes, disk } = open();

		await sync({ note: { ...DEFAULT_SETTINGS.note, path: "Synced/{{title}}.md" } });
		close(tab);

		expect(await writes()).toBe(0);
		expect(plugin.settings.note.path).toBe("Synced/{{title}}.md");
		expect((await disk()).note.path).toBe("Synced/{{title}}.md");
	});

	test("an import wins over an edit in progress to the same field", async () => {
		const { tab, field, disk } = open();

		type(field("Episode note path"), "mine");
		await (
			tab as unknown as {
				applyImportedSettings(imported: Partial<IPodNotesSettings>): Promise<void>;
			}
		).applyImportedSettings({
			note: { path: "Imported/{{title}}.md", template: "# {{title}}" },
		});

		expect((await disk()).note).toEqual({
			path: "Imported/{{title}}.md",
			template: "# {{title}}",
		});
		expect(field("Episode note path").value).toBe("Imported/{{title}}.md");
	});

	test("Speaker labels stays locked during import and unlocks once it ends", async () => {
		const { plugin, tab, toggle } = open({
			transcript: { ...DEFAULT_SETTINGS.transcript, provider: "deepgram" },
		});
		let release!: () => void;
		vi.spyOn(plugin, "saveSettingsStrict")
			.mockImplementationOnce(
				() =>
					new Promise<void>((resolve) => {
						release = resolve;
					}),
			)
			.mockResolvedValue(undefined);
		const importing = (
			tab as unknown as {
				applyImportedSettings(imported: Partial<IPodNotesSettings>): Promise<void>;
			}
		).applyImportedSettings({ defaultPlaybackRate: 1.25 });
		await Promise.resolve();
		expect(toggle("Speaker labels").disabled).toBe(true);

		plugin.setAutoQueue(!plugin.settings.autoQueue);
		const disabledDuringImport = toggle("Speaker labels").disabled;
		release();
		await importing;

		expect(disabledDuringImport).toBe(true);
		expect(toggle("Speaker labels").disabled).toBe(false);
	});

	test("a number field applies a usable entry as typed and shows the saved value for one it cannot use once the edit completes", async () => {
		fakeTypingTime();
		const { plugin, field, writes } = open();
		const skip = field("Skip back (s)");

		for (const entry of ["", "0", "-5"]) {
			enter(skip, entry);
			vi.advanceTimersByTime(500);
			expect([skip.value, plugin.settings.skipBackwardLength]).toEqual([entry, 15]);
			pressEnter(skip);
			expect(skip.value).toBe("15");
		}
		expect(await writes()).toBe(0);

		enter(skip, "4");
		expect(plugin.settings.skipBackwardLength).toBe(4);
		enter(skip, "42");
		complete(skip);
		expect(plugin.settings.skipBackwardLength).toBe(42);
		expect(await writes()).toBe(1);
	});

	test("the episode limit reaches the lists as typed and saves after the pause", async () => {
		fakeTypingTime();
		const { plugin, field, writes } = open();
		const limit = field("Latest episodes per podcast");

		enter(limit, "1");
		enter(limit, "12");
		expect([get(plugin.library.episodeListLimit), plugin.settings.episodeListLimit]).toEqual([
			12, 12,
		]);
		expect(await writes()).toBe(0);

		vi.advanceTimersByTime(500);
		expect(await writes()).toBe(1);
	});

	test("a download path without {{title}} warns until it has one", () => {
		const { row, field } = open();
		const path = field("Download path");
		const warning = () =>
			row("Download path").querySelector(".setting-item-error")?.textContent;

		retype(path, "PodNotes/{{podcast}}");
		expect(warning()).toBe(
			"Without {{title}}, episodes share a file name and a second download to it fails. Add it, for example PodNotes/{{podcast}}/{{title}}.",
		);
		type(path, "/{{title}}");
		expect(warning()).toBeUndefined();
	});
});

describe("QuickAdd choice", () => {
	const TIMESTAMP = { template: "- {{time}} ", offset: 0 };

	/** Opens the tab with `plugins` as `app.plugins`. */
	function withQuickAdd(plugins: object, quickAddChoiceId?: string) {
		const opened = open({ timestamp: { ...TIMESTAMP, quickAddChoiceId } });
		Object.assign(opened.plugin.app, { plugins });
		opened.tab.display();
		const controls = () => [
			...opened
				.row("QuickAdd choice")
				.querySelectorAll<HTMLElement>(".setting-item-control > *"),
		];
		return {
			...opened,
			/** The row's controls a user sees, by their text, or an icon by its tooltip. */
			shown: () =>
				controls()
					.filter((control) => control.style.display !== "none")
					.map((control) => control.textContent || control.getAttribute("aria-label")),
			click: (label: string) =>
				controls()
					.find(
						(control) =>
							(control.textContent || control.getAttribute("aria-label")) === label,
					)!
					.click(),
		};
	}

	test("Choose... opens QuickAdd's picker and stores the id of the choice picked", async () => {
		const quickAdd = fakeQuickAdd({ log: "Log" });
		quickAdd.api.pickChoice.mockResolvedValue({ id: "log", name: "Log" });
		const { shown, click, disk } = withQuickAdd(quickAdd.plugins);
		expect(shown()).toEqual(["Choose...", "Create"]);

		click("Choose...");

		expect((await disk()).timestamp).toEqual({ ...TIMESTAMP, quickAddChoiceId: "log" });
		expect(shown()).toEqual(["Log", "Clear"]);
	});

	test("Escape in the picker keeps the choice set before", async () => {
		const quickAdd = fakeQuickAdd({ log: "Log" });
		quickAdd.api.pickChoice.mockRejectedValue(new Error("No input given."));
		const { shown, click, writes, plugin } = withQuickAdd(quickAdd.plugins, "log");

		click("Log");

		expect(await writes()).toBe(0);
		expect(quickAdd.api.pickChoice).toHaveBeenCalledOnce();
		expect(plugin.settings.timestamp.quickAddChoiceId).toBe("log");
		expect(shown()).toEqual(["Log", "Clear"]);
	});

	test("Clear unsets the choice and leaves QuickAdd's choices alone", async () => {
		const quickAdd = fakeQuickAdd({ log: "Log" });
		const { shown, click, disk } = withQuickAdd(quickAdd.plugins, "log");

		click("Clear");

		expect((await disk()).timestamp).toEqual(TIMESTAMP);
		expect(shown()).toEqual(["Choose...", "Create"]);
		expect(quickAdd.choices).toEqual({ log: "Log" });
	});

	test("Create adds QuickAdd's ready-made choice and stores it", async () => {
		const quickAdd = fakeQuickAdd({ log: "Log" });
		const { shown, click, disk } = withQuickAdd(quickAdd.plugins);

		click("Create");

		expect((await disk()).timestamp).toEqual({
			...TIMESTAMP,
			quickAddChoiceId: "podnotes-capture",
		});
		expect(quickAdd.choices).toEqual({ log: "Log", "podnotes-capture": "Podcast capture" });
		expect(shown()).toEqual(["Podcast capture", "Clear"]);
	});

	test("Create again keeps the ready-made choice QuickAdd already has, under its name there", async () => {
		const quickAdd = fakeQuickAdd({ "podnotes-capture": "Episode log" });
		const { shown, click, disk } = withQuickAdd(quickAdd.plugins);

		click("Create");

		expect((await disk()).timestamp.quickAddChoiceId).toBe("podnotes-capture");
		expect(shown()).toEqual(["Episode log", "Clear"]);
	});

	test("Create says so when QuickAdd fails to import its choice, and stores nothing", async () => {
		const quickAdd = fakeQuickAdd();
		quickAdd.api.importPackage.mockRejectedValue(new Error("Could not save settings"));
		vi.spyOn(console, "error").mockImplementation(() => {});
		const notice = vi.spyOn(obsidian, "Notice");
		const { shown, click, writes } = withQuickAdd(quickAdd.plugins);

		click("Create");

		await vi.waitFor(() =>
			expect(notice).toHaveBeenCalledWith("Could not create the QuickAdd choice"),
		);
		expect(await writes()).toBe(0);
		expect(shown()).toEqual(["Choose...", "Create"]);
	});

	test("shows the choice under its name in QuickAdd, after a rename too", () => {
		const quickAdd = fakeQuickAdd({ log: "Log" });
		const { shown, tab } = withQuickAdd(quickAdd.plugins, "log");
		expect(shown()).toEqual(["Log", "Clear"]);

		quickAdd.choices.log = "Podcast log";
		tab.display();

		expect(shown()).toEqual(["Podcast log", "Clear"]);
	});

	test("says Missing choice for a choice QuickAdd no longer has, and picks another", async () => {
		const quickAdd = fakeQuickAdd({ log: "Log" });
		quickAdd.api.pickChoice.mockResolvedValue({ id: "log", name: "Log" });
		const { shown, click, disk } = withQuickAdd(quickAdd.plugins, "deleted");
		expect(shown()).toEqual(["Missing choice", "Clear"]);

		click("Missing choice");

		expect((await disk()).timestamp.quickAddChoiceId).toBe("log");
		expect(shown()).toEqual(["Log", "Clear"]);
	});

	test("a button that asks for QuickAdd is named by its own words alone", () => {
		const { row } = withQuickAdd(unusableQuickAdd("Install").plugins);

		expect(row("QuickAdd choice").querySelector("button")).toHaveAccessibleName(
			"Install QuickAdd",
		);
	});

	test.each(["Install", "Enable", "Update"] as const)(
		"says %s QuickAdd, which opens Community plugins, until QuickAdd can pick choices",
		async (fix) => {
			const { plugins } = unusableQuickAdd(fix);
			const { shown, click, writes, plugin } = withQuickAdd(plugins);
			expect(shown()).toEqual([`${fix} QuickAdd`]);

			click(`${fix} QuickAdd`);

			expect(
				(plugin.app as unknown as { setting: { openTabById: unknown } }).setting
					.openTabById,
			).toHaveBeenCalledWith("community-plugins");
			expect(await writes()).toBe(0);
			expect(withQuickAdd(plugins, "log").shown()).toEqual([`${fix} QuickAdd`, "Clear"]);
		},
	);
});

describe("Default speed", () => {
	const options = (select: HTMLSelectElement) =>
		[...select.options].map((option) => option.textContent);

	test("offers the player's speeds and saves the one chosen, quarter steps included", async () => {
		const { select, writes, disk } = open();
		const speed = select("Default speed");

		expect(options(speed)).toEqual(["0.75×", "1×", "1.25×", "1.5×", "1.75×", "2×"]);
		expect(speed.value).toBe("1");

		choose(speed, "1.25");

		expect(await writes()).toBe(1);
		const saved = await disk();
		expect(saved.defaultPlaybackRate).toBe(1.25);
		expect(decodePodNotesData(saved).settings.defaultPlaybackRate).toBe(1.25);
	});

	test("shows a saved speed the player does not offer, without saving it", async () => {
		const { select, writes } = open({ defaultPlaybackRate: 1.3 });
		const speed = select("Default speed");

		expect(options(speed)).toEqual(["0.75×", "1×", "1.25×", "1.3×", "1.5×", "1.75×", "2×"]);
		expect(speed.value).toBe("1.3");
		expect(await writes()).toBe(0);
	});
});

describe("Headset and lock screen", () => {
	test("offers each button's actions and saves the one chosen", async () => {
		const { plugin, select, writes } = open();
		const labels = (name: string) =>
			[...select(name).options].map((option) => [option.value, option.textContent]);

		expect(labels("Previous track")).toEqual([
			["captureTimestamp", "Capture timestamp"],
			["skipBackward", "Back by the skip length"],
			["previousChapter", "Previous chapter"],
		]);
		expect(labels("Next track")).toEqual([
			["skipForward", "Forward by the skip length"],
			["nextInQueue", "Next in queue"],
			["nextChapter", "Next chapter"],
			["captureTimestamp", "Capture timestamp"],
		]);
		expect([select("Previous track").value, select("Next track").value]).toEqual([
			"captureTimestamp",
			"skipForward",
		]);

		choose(select("Next track"), "nextChapter");

		expect(plugin.settings.headsetNextTrack).toBe("nextChapter");
		expect(await writes()).toBe(1);
	});
});

describe("Queue episodes I switch away from", () => {
	test("follows a change made on the Queue page while Settings is open, until it closes", async () => {
		const { plugin, tab, toggle, writes } = open();
		const queueToggle = toggle("Queue episodes I switch away from");
		expect(queueToggle.checked).toBe(true);

		plugin.setAutoQueue(false);
		expect(queueToggle.checked).toBe(false);
		expect(await writes()).toBe(1);

		queueToggle.click();
		expect(plugin.settings.autoQueue).toBe(true);
		expect(await writes()).toBe(2);

		close(tab);
		plugin.setAutoQueue(false);
		expect(queueToggle.checked).toBe(true);
	});
});

describe("Import and export", () => {
	test("Include API keys starts off each time Settings opens", async () => {
		const { plugin, tab, toggle, field, row } = open();

		toggle("Include API keys").click();
		close(tab);
		tab.display();
		expect(toggle("Include API keys").checked).toBe(false);

		retype(field("Export settings"), "Backup");
		row("Export settings").querySelector("button")!.click();

		await vi.waitFor(() => expect(plugin.app.vault.create).toHaveBeenCalled());
		expect(plugin.credentials.exportValues).not.toHaveBeenCalled();
		const [fileName, contents] = vi.mocked(plugin.app.vault.create).mock.calls[0];
		expect(fileName).toBe("Backup.json");
		expect(JSON.parse(contents as string)).not.toHaveProperty("secrets");
	});

	test("stacks export filename fields above Export on phones, and keeps them side by side on desktop", () => {
		const { row } = open();
		const style = document.createElement("style");
		const obsidianMobile =
			".setting-item-control { display: flex; flex-direction: row; align-items: center; } .is-phone .setting-item-control > * { flex: 1; }";
		const pluginStyles = readFileSync(
			path.resolve(import.meta.dirname, "../../../styles.css"),
			"utf8",
		);
		style.textContent = `${obsidianMobile}\n${pluginStyles}`;
		document.head.append(style);
		onTestFinished(() => {
			style.remove();
			document.body.classList.remove("is-phone");
		});

		const layout = (name: string) => {
			const controlEl = row(name).querySelector<HTMLElement>(".setting-item-control")!;
			const input = controlEl.querySelector<HTMLInputElement>("input")!;
			const button = controlEl.querySelector<HTMLButtonElement>("button")!;
			const controlStyle = getComputedStyle(controlEl);
			const inputStyle = getComputedStyle(input);
			const buttonStyle = getComputedStyle(button);
			return {
				direction: controlStyle.flexDirection,
				align: controlStyle.alignItems,
				input: { flex: inputStyle.flex, width: inputStyle.width },
				button: { flex: buttonStyle.flex, width: buttonStyle.width },
			};
		};

		for (const name of ["Export OPML", "Export settings"]) {
			expect(layout(name).direction).toBe("row");
		}

		document.body.classList.add("is-phone");
		for (const name of ["Export OPML", "Export settings"]) {
			expect(layout(name)).toEqual({
				direction: "column",
				align: "stretch",
				input: { flex: "0 0 auto", width: "100%" },
				button: { flex: "0 0 auto", width: "100%" },
			});
		}
	});
});
