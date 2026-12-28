// @vitest-environment jsdom
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { Notice, type RequestUrlParam } from "obsidian";
import { deferred, feedDocument, MemoryStorage } from "../../tests/mocks/feeds";
import {
	createMockPlugin,
	getEpisodeAudioBufferMock,
	installTranscriptionMocks,
	mockEpisode,
	noticeMessages,
} from "../../tests/mocks/transcriptionService";
import { MP3_STREAMS, mp3Bytes, mp3Seconds, voicedMp3Bytes } from "../../tests/mocks/mp3";
import { providerMock, sentBytes, sentForm, sentText } from "../../tests/mocks/providerRequestUrl";
import { FeedRepository } from "./FeedRepository";
import { TranscriptionService } from "./TranscriptionService";
import type PodNotes from "src/main";
import type { Episode } from "src/types/Episode";
import type { LocalEpisode } from "src/types/LocalEpisode";
import type { PodcastFeed } from "src/types/PodcastFeed";
import { privateFeedPlaceholder } from "src/utility/privateFeedUrl";

vi.mock("obsidian", async (importOriginal) => {
	const { mockedObsidian } = await import("../../tests/mocks/transcriptionService");
	return mockedObsidian(await importOriginal<typeof import("obsidian")>());
});

async function settlesAfterMicrotasks(promise: Promise<unknown>): Promise<boolean> {
	let settled = false;
	void promise.then(
		() => {
			settled = true;
		},
		() => {
			settled = true;
		},
	);

	for (let turn = 0; turn < 10 && !settled; turn++) await Promise.resolve();
	return settled;
}

vi.mock("../downloadEpisode", async () => ({
	getEpisodeAudioBuffer: (await import("../../tests/mocks/transcriptionService"))
		.getEpisodeAudioBufferMock,
}));

installTranscriptionMocks();

type AudioJob = { episode: Episode; source: { kind: "audio" } };
const audioJob: AudioJob = { episode: mockEpisode, source: { kind: "audio" } };

/** Runs one audio job to its end, as the queue does. */
const transcribe = (plugin: PodNotes, episode = mockEpisode) =>
	(
		new TranscriptionService(plugin) as unknown as {
			transcribeEpisode: (job: AudioJob) => Promise<void>;
		}
	).transcribeEpisode({ episode, source: { kind: "audio" } });

/**
 * Fake time that only a wait moves, straight to its end. The notice's ticks stay real: they
 * would move the clock while a form is encoded, which takes as long as the platform likes.
 */
const fakeWaits = () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	vi.setTimerTickMode("nextTimerAsync");
};

/** The last message of the job's progress notice, after every timer has run. */
const finalNotice = async (plugin: PodNotes, episode = mockEpisode): Promise<string> => {
	vi.useFakeTimers();
	const setMessage = vi.spyOn(Notice.prototype, "setMessage");
	const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		const pending = transcribe(plugin, episode);
		await vi.runAllTimersAsync();
		await pending;
		const calls = setMessage.mock.calls;
		const message = String(calls[calls.length - 1][0]);
		return message.slice(message.indexOf("\n\n") + 2);
	} finally {
		setMessage.mockRestore();
		consoleError.mockRestore();
		vi.useRealTimers();
	}
};

const savedNote = (plugin: PodNotes) =>
	String(vi.mocked(plugin.app.vault.create).mock.calls[0]?.[1]);

const openAIReturns = (text: string) =>
	providerMock.mockImplementation(async () => Response.json({ text }));

const sentFile = async (request: RequestUrlParam) => (await sentForm(request)).get("file") as File;

const openAIError = (status: number, error: Record<string, unknown>) => async () =>
	Response.json({ error }, { status });

const rateLimited = (headers: Record<string, string>) =>
	Response.json(
		{ error: { message: "Rate limit reached for requests.", code: "rate_limit_exceeded" } },
		{ status: 429, headers },
	);

/**
 * A feed repository with `feed` saved under its title. Loading it gives a document that
 * lists `episodes`, fetched from the address `resolveUrl` gives for the feed.
 */
function savedFeedRepository(
	feed: PodcastFeed,
	episodes: readonly Episode[],
	resolveUrl: (feed: Pick<PodcastFeed, "url">) => string | null = ({ url }) => url,
): FeedRepository {
	const feeds = new FeedRepository({
		load: async () => feedDocument(feed.title, episodes),
		resolveUrl,
		storage: new MemoryStorage(),
		now: Date.now,
	});
	feeds.setSubscriptions({ [feed.title]: feed });
	return feeds;
}

const publicFeed: PodcastFeed = {
	title: "Test Podcast",
	url: "https://example.com/feed.xml",
	artworkUrl: "",
};

/** An hour of MP3 in 3.2 MB, which OpenAI takes in two parts of 26 min 48 s. */
const twoPartStream = MP3_STREAMS.mpeg25At8Kbps;
const twoPartFrames = 44_668;
const twoPartAudio = () => ({
	buffer: mp3Bytes(twoPartStream, twoPartFrames).buffer,
	extension: "mp3",
});

describe("TranscriptionService", () => {
	describe("transcribeCurrentEpisode validation", () => {
		test("shows notice when no API key is configured", async () => {
			const mockPlugin = createMockPlugin({ openAIKey: "" });
			const service = new TranscriptionService(mockPlugin);

			await service.transcribeCurrentEpisode();

			expect(noticeMessages).toEqual([
				"Select or create an OpenAI API key in the transcript settings on this device.",
			]);
		});

		test("asks for the key of the provider the settings choose", async () => {
			const service = new TranscriptionService(createMockPlugin({ provider: "deepgram" }));

			await service.transcribeCurrentEpisode();

			expect(noticeMessages).toEqual([
				"Select or create a Deepgram API key in the transcript settings on this device.",
			]);
		});

		test.each([
			[
				"Transcribe current episode",
				(service: TranscriptionService) => service.transcribeCurrentEpisode(),
			],
			[
				"Transcribe current episode from audio",
				(service: TranscriptionService) => service.transcribeCurrentEpisodeFromAudio(),
			],
		])(
			"%s refuses a provider this version does not have, and sends nothing",
			async (_command, run) => {
				const plugin = createMockPlugin({
					provider: "assemblyai",
					model: "universal-3-6-pro",
				});

				await run(new TranscriptionService(plugin));

				expect(noticeMessages).toEqual([
					"This version of PodNotes cannot transcribe with assemblyai. Update PodNotes, or choose another provider in the transcript settings.",
				]);
				expect(getEpisodeAudioBufferMock).not.toHaveBeenCalled();
				expect(providerMock).not.toHaveBeenCalled();
				expect(plugin.settings.transcript).toMatchObject({
					provider: "assemblyai",
					model: "universal-3-6-pro",
				});
			},
		);

		test("refuses an episode whose note is already at the transcript path", async () => {
			const path = "Transcripts/Test Podcast/Test Episode.md";
			const service = new TranscriptionService(
				createMockPlugin({ existingTranscriptPath: path }),
			);

			await service.transcribeCurrentEpisode();

			expect(noticeMessages).toEqual([
				`You've already transcribed this episode - found ${path}.`,
			]);
			expect(getEpisodeAudioBufferMock).not.toHaveBeenCalled();
		});

		test("shows notice when no episode is playing", async () => {
			const mockPlugin = createMockPlugin({ podcast: null });
			const service = new TranscriptionService(mockPlugin);

			await service.transcribeCurrentEpisode();

			expect(noticeMessages).toEqual(["No episode is currently playing."]);
		});
	});

	describe("dispose", () => {
		test("starts no work and reads no credential after unload", async () => {
			const plugin = createMockPlugin();
			const service = new TranscriptionService(plugin);
			service.dispose();

			await service.transcribeCurrentEpisode();
			service.transcribeCurrentEpisodeFromAudio();

			expect(getEpisodeAudioBufferMock).not.toHaveBeenCalled();
			expect(plugin.credentials.get).not.toHaveBeenCalled();
		});

		test("settles promptly when unloaded during audio acquisition", async () => {
			const audioRequest = deferred<{ buffer: ArrayBuffer; extension: string }>();
			getEpisodeAudioBufferMock.mockReturnValue(audioRequest.promise);
			const plugin = createMockPlugin();
			const service = new TranscriptionService(plugin);
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
			const pending = (
				service as unknown as {
					transcribeEpisode: (job: AudioJob) => Promise<void>;
				}
			).transcribeEpisode(audioJob);
			await vi.waitFor(() => expect(getEpisodeAudioBufferMock).toHaveBeenCalledOnce());

			service.dispose();
			const settledPromptly = await settlesAfterMicrotasks(pending);
			audioRequest.reject(new Error("late audio failure"));
			await pending;

			expect(settledPromptly).toBe(true);
			expect(plugin.app.vault.create).not.toHaveBeenCalled();
			expect(consoleError).not.toHaveBeenCalled();
			consoleError.mockRestore();
		});

		test("sends nothing for audio that arrives after unload", async () => {
			const audioRequest = deferred<{ buffer: ArrayBuffer; extension: string }>();
			getEpisodeAudioBufferMock.mockReturnValue(audioRequest.promise);
			const service = new TranscriptionService(createMockPlugin());
			const pending = (
				service as unknown as {
					transcribeEpisode: (job: AudioJob) => Promise<void>;
				}
			).transcribeEpisode(audioJob);
			await vi.waitFor(() => expect(getEpisodeAudioBufferMock).toHaveBeenCalledOnce());

			service.dispose();
			await pending;
			audioRequest.resolve({ buffer: new ArrayBuffer(1024), extension: "mp3" });
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(providerMock).not.toHaveBeenCalled();
		});

		test("decodes no audio that arrives after unload", async () => {
			const audioRequest = deferred<{ buffer: ArrayBuffer; extension: string }>();
			getEpisodeAudioBufferMock.mockReturnValue(audioRequest.promise);
			// A count, because a failed assertion on the call would print its 24 MB argument.
			let decodes = 0;
			vi.stubGlobal(
				"AudioContext",
				class {
					async decodeAudioData(): Promise<never> {
						decodes++;
						throw new Error("Unsupported codec");
					}
					async close(): Promise<void> {}
				},
			);
			const service = new TranscriptionService(createMockPlugin());
			const pending = (
				service as unknown as {
					transcribeEpisode: (job: AudioJob) => Promise<void>;
				}
			).transcribeEpisode(audioJob);
			await vi.waitFor(() => expect(getEpisodeAudioBufferMock).toHaveBeenCalledOnce());

			service.dispose();
			await pending;
			// Over OpenAI's size cap, so it would be decoded into WAV parts.
			audioRequest.resolve({ buffer: new ArrayBuffer(24_000_001), extension: "ogg" });
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(decodes).toBe(0);
		});

		test("decodes no audio whose length its metadata gives after unload", async () => {
			getEpisodeAudioBufferMock.mockResolvedValue({
				buffer: new ArrayBuffer(4096),
				extension: "m4a",
			});
			// Longer than OpenAI's length cap, so it would be decoded into WAV parts.
			const duration = vi
				.spyOn(HTMLMediaElement.prototype, "duration", "get")
				.mockReturnValue(3000);
			// The probe's element loads nothing until the test fires its metadata.
			let probe: HTMLElement | undefined;
			const createElement = document.createElement.bind(document);
			const create = vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
				const element = createElement(tag);
				if (tag === "audio") probe = element;
				return element;
			});
			const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");
			Object.defineProperty(HTMLMediaElement.prototype, "src", { ...src, set() {} });
			onTestFinished(() => {
				duration.mockRestore();
				create.mockRestore();
				if (src) Object.defineProperty(HTMLMediaElement.prototype, "src", src);
			});
			let decodes = 0;
			vi.stubGlobal(
				"AudioContext",
				class {
					async decodeAudioData(): Promise<never> {
						decodes++;
						throw new Error("Unsupported codec");
					}
					async close(): Promise<void> {}
				},
			);
			const service = new TranscriptionService(createMockPlugin());
			const pending = (
				service as unknown as {
					transcribeEpisode: (job: AudioJob) => Promise<void>;
				}
			).transcribeEpisode(audioJob);
			await vi.waitFor(() => expect(probe).toBeDefined());

			service.dispose();
			probe?.dispatchEvent(new Event("loadedmetadata"));
			await pending;
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(decodes).toBe(0);
		});

		test("downloads no audio when unloaded while it looks the episode up in its feed", async () => {
			const lookup = deferred<ReturnType<typeof feedDocument>>();
			const load = vi.fn(() => lookup.promise);
			const feeds = new FeedRepository({
				load,
				resolveUrl: ({ url }) => url,
				storage: new MemoryStorage(),
				now: Date.now,
			});
			feeds.setSubscriptions({ [publicFeed.title]: publicFeed });
			const service = new TranscriptionService(
				createMockPlugin({
					provider: "deepgram",
					speakers: true,
					deepgramKey: "deepgram-key",
					feeds,
				}),
			);
			const pending = (
				service as unknown as {
					transcribeEpisode: (job: AudioJob) => Promise<void>;
				}
			).transcribeEpisode(audioJob);
			await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());

			service.dispose();
			await pending;
			// The feed does not list the episode, so its audio would be uploaded.
			lookup.resolve(feedDocument(publicFeed.title, []));
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(getEpisodeAudioBufferMock).not.toHaveBeenCalled();
			expect(providerMock).not.toHaveBeenCalled();
		});

		test.each([
			["OpenAI", {}, { text: "This must not be saved." }],
			[
				"Deepgram",
				{ provider: "deepgram", speakers: true, deepgramKey: "deepgram-key" } as const,
				deepgramAnswer([{ word: "Unsaved.", start: 0, end: 1, speaker: 0 }]),
			],
		])(
			"aborts active %s work without writing a note or updating notices",
			async (_provider, overrides, answer) => {
				const plugin = createMockPlugin(overrides);
				const service = new TranscriptionService(plugin);
				let finishRequest!: (response: Response) => void;
				providerMock.mockImplementation(
					() =>
						new Promise((resolve) => {
							finishRequest = resolve;
						}),
				);
				const setMessage = vi.spyOn(Notice.prototype, "setMessage");
				const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
				try {
					const pending = (
						service as unknown as {
							transcribeEpisode: (job: AudioJob) => Promise<void>;
						}
					).transcribeEpisode(audioJob);
					await vi.waitFor(() => expect(providerMock).toHaveBeenCalledOnce());

					const messagesBeforeDispose = setMessage.mock.calls.length;
					service.dispose();
					const settledPromptly = await settlesAfterMicrotasks(pending);
					finishRequest(Response.json(answer));
					await pending;

					expect(settledPromptly).toBe(true);
					expect(plugin.app.vault.create).not.toHaveBeenCalled();
					expect(setMessage).toHaveBeenCalledTimes(messagesBeforeDispose);
					expect(consoleError).not.toHaveBeenCalled();
				} finally {
					setMessage.mockRestore();
					consoleError.mockRestore();
				}
			},
		);

		test("cancels a completed notice hide timer when disposed", async () => {
			vi.useFakeTimers();
			const hide = vi.spyOn(Notice.prototype, "hide");
			try {
				openAIReturns("Completed transcript.");
				const plugin = createMockPlugin();
				const service = new TranscriptionService(plugin);
				await (
					service as unknown as {
						transcribeEpisode: (job: AudioJob) => Promise<void>;
					}
				).transcribeEpisode(audioJob);

				expect(hide).not.toHaveBeenCalled();
				service.dispose();
				expect(hide).toHaveBeenCalledOnce();

				await vi.advanceTimersByTimeAsync(5000);
				expect(hide).toHaveBeenCalledOnce();
			} finally {
				hide.mockRestore();
				vi.useRealTimers();
			}
		});
	});

	describe("several episodes at once", () => {
		const start = (plugin: PodNotes, service: TranscriptionService, titles: string[]) => {
			for (const title of titles) {
				(plugin.api as { podcast: Episode }).podcast = { ...mockEpisode, title };
				service.transcribeCurrentEpisodeFromAudio();
			}
		};

		test("four run together, each saving its own note", async () => {
			const answer = deferred<void>();
			providerMock.mockImplementation(async () => {
				await answer.promise;
				return Response.json({ text: "Hello." });
			});
			const plugin = createMockPlugin();
			const service = new TranscriptionService(plugin);

			start(plugin, service, ["One", "Two", "Three", "Four", "Four"]);

			await vi.waitFor(() => expect(providerMock).toHaveBeenCalledTimes(4));
			expect(noticeMessages.at(-1)).toBe("This episode is already transcribing.");
			expect(service.busy).toBe(true);
			answer.resolve();
			await vi.waitFor(() => expect(service.busy).toBe(false));
			expect(plugin.app.vault.create).toHaveBeenCalledTimes(4);
			service.dispose();
		});

		test("cancelling ends every request that never answers, and a new run works", async () => {
			providerMock.mockImplementation(() => new Promise(() => {}));
			const plugin = createMockPlugin();
			const service = new TranscriptionService(plugin);
			const setMessage = vi.spyOn(Notice.prototype, "setMessage");
			onTestFinished(() => setMessage.mockRestore());
			start(plugin, service, ["One", "Two"]);
			await vi.waitFor(() => expect(providerMock).toHaveBeenCalledTimes(2));

			service.cancelAll();

			await vi.waitFor(() => expect(service.busy).toBe(false));
			expect(
				setMessage.mock.calls.filter(([text]) =>
					String(text).endsWith("Transcription cancelled."),
				),
			).toHaveLength(2);
			expect(plugin.app.vault.create).not.toHaveBeenCalled();

			openAIReturns("Hello.");
			start(plugin, service, ["One"]);
			await vi.waitFor(() => expect(plugin.app.vault.create).toHaveBeenCalledOnce());
			service.dispose();
		});
	});

	test("a lookup of the feed's transcript that never answers can be cancelled", async () => {
		const plugin = createMockPlugin({ loadFeed: () => new Promise(() => {}) });
		const service = new TranscriptionService(plugin);

		const pending = service.transcribeCurrentEpisode();
		expect(service.busy).toBe(true);
		service.cancelAll();
		await pending;

		expect(service.busy).toBe(false);
		expect(noticeMessages).toEqual([]);
	});

	test("audio that arrives after a cancel does not replace the cancelled notice", async () => {
		const audio = deferred<{ buffer: ArrayBuffer; extension: string }>();
		getEpisodeAudioBufferMock.mockReturnValue(audio.promise);
		const setMessage = vi.spyOn(Notice.prototype, "setMessage");
		onTestFinished(() => setMessage.mockRestore());
		const service = new TranscriptionService(createMockPlugin());
		service.transcribeCurrentEpisodeFromAudio();
		await vi.waitFor(() => expect(getEpisodeAudioBufferMock).toHaveBeenCalledOnce());

		service.cancelAll();
		audio.resolve({ buffer: new ArrayBuffer(1024), extension: "mp3" });
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(String(setMessage.mock.calls.at(-1)?.[0])).toMatch(/Transcription cancelled\.$/);
		expect(providerMock).not.toHaveBeenCalled();
		service.dispose();
	});

	describe("the progress notice", () => {
		const hiddenAfter = async (plugin: PodNotes, ms: number): Promise<boolean> => {
			vi.useFakeTimers();
			const hide = vi.spyOn(Notice.prototype, "hide");
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				await transcribe(plugin);
				await vi.advanceTimersByTimeAsync(ms);
				return hide.mock.calls.length > 0;
			} finally {
				hide.mockRestore();
				consoleError.mockRestore();
				vi.useRealTimers();
			}
		};

		test("hides 5 s after a transcript is saved", async () => {
			openAIReturns("Completed transcript.");

			expect(await hiddenAfter(createMockPlugin(), 5000)).toBe(true);
		});

		test("stays until clicked after a failure", async () => {
			providerMock.mockImplementation(openAIError(401, { message: "Incorrect API key." }));

			expect(await hiddenAfter(createMockPlugin(), 60 * 60_000)).toBe(false);
		});
	});

	describe("an OpenAI transcript", () => {
		test("sends OpenAI the model, the episode file and the JSON format", async () => {
			const audio = new Uint8Array(2048).map((_, index) => (index * 23) % 251);
			getEpisodeAudioBufferMock.mockResolvedValue({ buffer: audio.buffer, extension: "mp3" });
			openAIReturns("Hello.");

			await transcribe(createMockPlugin());

			expect(providerMock).toHaveBeenCalledOnce();
			const [request] = providerMock.mock.calls[0];
			expect(request.url).toBe("https://api.openai.com/v1/audio/transcriptions");
			expect(request.method).toBe("POST");
			expect(request.headers).toEqual({ Authorization: "Bearer test-api-key" });
			const form = await sentForm(request);
			expect([...form.keys()]).toEqual(["model", "file", "response_format"]);
			expect(form.get("model")).toBe("gpt-transcribe");
			expect(form.get("response_format")).toBe("json");
			const file = form.get("file") as File;
			expect(file.name).toBe("audio.mp3");
			expect(file.type).toBe("audio/mp3");
			expect(new Uint8Array(await file.arrayBuffer())).toEqual(audio);
		});

		test("is saved as paragraphs without timestamps", async () => {
			const sentence = "This sentence is forty characters long. ";
			openAIReturns(sentence.repeat(20));
			const plugin = createMockPlugin();

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			const paragraph = sentence.repeat(13).trim();
			expect(plugin.app.vault.create).toHaveBeenCalledExactlyOnceWith(
				"Transcripts/Test Podcast/Test Episode.md",
				`# Test Episode\n\n${paragraph}\n\n${sentence.repeat(7).trim()}`,
			);
		});

		test.each(["", "   \n\t  "])("writes no note for the text %j", async (text) => {
			openAIReturns(text);
			const plugin = createMockPlugin();

			await expect(finalNotice(plugin)).resolves.toBe(
				"Transcription failed: OpenAI found no speech in this episode.",
			);

			expect(plugin.app.vault.create).not.toHaveBeenCalled();
		});

		test("with speaker labels on is saved without them, and the notice names the providers that label speakers and stays", async () => {
			vi.useFakeTimers();
			const hide = vi.spyOn(Notice.prototype, "hide");
			const setMessage = vi.spyOn(Notice.prototype, "setMessage");
			try {
				openAIReturns("Hello there. Hi!");
				const plugin = createMockPlugin({ speakers: true });

				await transcribe(plugin);
				await vi.advanceTimersByTimeAsync(60 * 60_000);

				expect(String(setMessage.mock.calls.at(-1)?.[0])).toMatch(
					/\n\nSaved without speaker labels, because GPT Transcribe does not label speakers\. These providers do: ElevenLabs, Deepgram, OpenRouter\.$/,
				);
				expect(hide).not.toHaveBeenCalled();
				expect(savedNote(plugin)).toBe("# Test Episode\n\nHello there. Hi!");
				const form = await sentForm(providerMock.mock.calls[0][0]);
				expect([...form.keys()]).toEqual(["model", "file", "response_format"]);
				expect(form.get("model")).toBe("gpt-transcribe");
			} finally {
				hide.mockRestore();
				setMessage.mockRestore();
				vi.useRealTimers();
			}
		});

		test("a model this version does not have runs the recommended model, and the notice says so", async () => {
			openAIReturns("Hello there.");
			const plugin = createMockPlugin({ model: "gpt-transcribe-2" });

			await expect(finalNotice(plugin)).resolves.toBe(
				"This version of PodNotes has no gpt-transcribe-2 model, so OpenAI used GPT Transcribe.",
			);

			const form = await sentForm(providerMock.mock.calls[0][0]);
			expect(form.get("model")).toBe("gpt-transcribe");
			expect(savedNote(plugin)).toBe("# Test Episode\n\nHello there.");
			expect(plugin.settings.transcript.model).toBe("gpt-transcribe-2");
		});

		test("reads the current OpenAI key for each transcription", async () => {
			openAIReturns("Hello.");
			const plugin = createMockPlugin({ openAIKey: "first-key" });
			const service = new TranscriptionService(plugin) as unknown as {
				transcribeEpisode: (job: AudioJob) => Promise<void>;
			};

			await service.transcribeEpisode(audioJob);
			vi.mocked(plugin.credentials.get).mockImplementation((_settings, kind) =>
				kind === "openai" ? "second-key" : null,
			);
			await service.transcribeEpisode(audioJob);

			const authorization = (call: number) =>
				providerMock.mock.calls[call][0].headers?.Authorization;
			expect(providerMock).toHaveBeenCalledTimes(2);
			expect(authorization(0)).toBe("Bearer first-key");
			expect(authorization(1)).toBe("Bearer second-key");
		});
	});

	describe("an episode over one request's limits", () => {
		test("goes to OpenAI in parts no longer than 2,070 s, one at a time, and reads in order", async () => {
			getEpisodeAudioBufferMock.mockResolvedValue(twoPartAudio());
			const sentSeconds: number[] = [];
			let inFlight = 0;
			let mostInFlight = 0;
			providerMock.mockImplementation(async (request) => {
				mostInFlight = Math.max(mostInFlight, ++inFlight);
				const seconds = mp3Seconds(twoPartStream, (await sentFile(request)).size);
				sentSeconds.push(seconds);
				await new Promise((resolve) => setTimeout(resolve, 0));
				inFlight--;
				return Response.json({ text: `Part ${sentSeconds.length}.` });
			});
			const plugin = createMockPlugin();

			await transcribe(plugin);

			expect(sentSeconds).toHaveLength(2);
			expect(Math.max(...sentSeconds)).toBeLessThanOrEqual(2070);
			expect(sentSeconds[0] + sentSeconds[1]).toBeCloseTo(
				mp3Seconds(twoPartStream, twoPartFrames * twoPartStream.frameBytes),
			);
			expect(mostInFlight).toBe(1);
			expect(savedNote(plugin)).toBe("# Test Episode\n\nPart 1. Part 2.");
		});

		test("a file goes to OpenAI whole up to 25 MB a request, its multipart fields counted", async () => {
			openAIReturns("Hello.");
			const audioOf = (bytes: number) =>
				getEpisodeAudioBufferMock.mockResolvedValue({
					buffer: new ArrayBuffer(bytes),
					extension: "ogg",
				});

			audioOf(24_999_000);
			await expect(finalNotice(createMockPlugin())).resolves.toBe(
				"Transcription completed and saved.",
			);
			const sent = sentBytes(providerMock.mock.calls[0][0]).byteLength;
			expect(sent).toBeGreaterThan(24_999_000);
			expect(sent).toBeLessThanOrEqual(25_000_000);

			// The file alone fits and the request does not, so it would be cut into parts.
			audioOf(24_999_900);
			await expect(finalNotice(createMockPlugin())).resolves.toMatch(/Could not split ogg/);
			expect(providerMock).toHaveBeenCalledOnce();
		});

		test("keeps the parts that worked, marks the one that failed, and says so", async () => {
			getEpisodeAudioBufferMock.mockResolvedValue(twoPartAudio());
			let sends = 0;
			providerMock.mockImplementation(async () =>
				++sends === 1
					? Response.json({ text: "Good part." })
					: new Response("boom", { status: 500 }),
			);
			const plugin = createMockPlugin();

			await expect(finalNotice(plugin)).resolves.toBe(
				"Transcription saved, but 1 of 2 chunk(s) failed - look for [Error transcribing chunk N] markers and re-run after deleting the note to retry.",
			);

			expect(sends).toBe(4);
			expect(savedNote(plugin)).toBe(
				"# Test Episode\n\nGood part. \\[Error transcribing chunk 2]",
			);
		});

		test("writes no note when one part fails and the other holds no speech", async () => {
			getEpisodeAudioBufferMock.mockResolvedValue(twoPartAudio());
			let sends = 0;
			providerMock.mockImplementation(async () =>
				++sends <= 3 ? new Response("boom", { status: 500 }) : Response.json({ text: " " }),
			);
			const plugin = createMockPlugin();

			await expect(finalNotice(plugin)).resolves.toBe(
				"Transcription failed: OpenAI failed (HTTP 500). Try again later.",
			);

			expect(plugin.app.vault.create).not.toHaveBeenCalled();
		});

		test.each([401, 402, 404, 400])(
			"stops at a %i on the first part and sends no second part",
			async (status) => {
				getEpisodeAudioBufferMock.mockResolvedValue(twoPartAudio());
				providerMock.mockImplementation(openAIError(status, { message: "No." }));
				const plugin = createMockPlugin();

				await finalNotice(plugin);

				expect(providerMock).toHaveBeenCalledOnce();
				expect(plugin.app.vault.create).not.toHaveBeenCalled();
			},
		);
	});

	describe("a failed request", () => {
		const quotaUsedUp = openAIError(429, {
			message: "You exceeded your current quota, please check your plan and billing details.",
			type: "insufficient_quota",
			code: "insufficient_quota",
		});

		test.each<[name: string, sends: number, respond: () => Promise<Response>, shown: string]>([
			[
				"401",
				1,
				openAIError(401, { message: "Incorrect API key provided: sk-test." }),
				"OpenAI rejected the API key. Check it in the transcript settings.",
			],
			[
				"402",
				1,
				openAIError(402, { message: "Payment required." }),
				"Your OpenAI account is out of credit. Add credit there, then try again.",
			],
			[
				"404",
				1,
				openAIError(404, { message: "The model `gpt-transcribe` does not exist." }),
				"OpenAI does not offer the gpt-transcribe model to this API key.",
			],
			[
				"400",
				1,
				openAIError(400, { message: "Audio file might be corrupted or unsupported." }),
				"OpenAI could not transcribe this audio.",
			],
			[
				"429 for a used-up quota",
				1,
				quotaUsedUp,
				"Your OpenAI account is out of credit. Add credit there, then try again.",
			],
			[
				"429",
				3,
				async () => rateLimited({}),
				"OpenAI is limiting how fast your key may be used. Try again in a few minutes.",
			],
			[
				"503 with an empty body",
				3,
				async () => new Response("", { status: 503 }),
				"OpenAI failed (HTTP 503). Try again later.",
			],
			[
				"200 that is not JSON",
				3,
				async () => new Response("<html>Sign in</html>"),
				"OpenAI failed (HTTP 200). Try again later.",
			],
			[
				"lost connection",
				3,
				() => Promise.reject(new TypeError("Failed to fetch")),
				"Could not reach OpenAI. Check your connection.",
			],
			[
				"429 that asks for no wait at all",
				3,
				async () => rateLimited({ "retry-after": "0" }),
				"OpenAI is limiting how fast your key may be used. Try again in a few minutes.",
			],
			[
				"413",
				1,
				openAIError(413, { message: "Maximum content size limit exceeded." }),
				"OpenAI refused this audio as too large.",
			],
		])("%s saves no note after %i of 3 sends", async (_name, sends, respond, shown) => {
			providerMock.mockImplementation(respond);
			const plugin = createMockPlugin();

			await expect(finalNotice(plugin)).resolves.toBe(`Transcription failed: ${shown}`);

			expect(providerMock).toHaveBeenCalledTimes(sends);
			expect(plugin.app.vault.create).not.toHaveBeenCalled();
		});

		test.each<[name: string, failure: () => Response, waitMs: number]>([
			["429 with Retry-After", () => rateLimited({ "retry-after": "4" }), 4000],
			["429 that asks to wait 90 s", () => rateLimited({ "retry-after": "90" }), 90_000],
			["429 with retry-after-ms", () => rateLimited({ "retry-after-ms": "1500" }), 1500],
			["503", () => new Response("", { status: 503 }), 1000],
		])("%s is sent again after the wait and the note is saved", async (_name, fail, waitMs) => {
			fakeWaits();
			try {
				const sentAt: number[] = [];
				providerMock.mockImplementation(async () => {
					sentAt.push(Date.now());
					return sentAt.length === 1 ? fail() : Response.json({ text: "Recovered." });
				});
				const plugin = createMockPlugin();

				await transcribe(plugin);

				expect(sentAt.map((time) => time - sentAt[0])).toEqual([0, waitMs]);
				expect(savedNote(plugin)).toBe("# Test Episode\n\nRecovered.");
			} finally {
				vi.useRealTimers();
			}
		});

		test("a server that asks to wait is asked again as often as it says, and the notice says so", async () => {
			vi.useFakeTimers();
			const setMessage = vi.spyOn(Notice.prototype, "setMessage");
			try {
				let sends = 0;
				providerMock.mockImplementation(async () =>
					++sends <= 6
						? rateLimited({ "retry-after": "90" })
						: Response.json({ text: "Recovered." }),
				);
				const plugin = createMockPlugin();

				const pending = transcribe(plugin);
				await vi.runAllTimersAsync();
				await pending;

				expect(sends).toBe(7);
				expect(savedNote(plugin)).toBe("# Test Episode\n\nRecovered.");
				expect(setMessage.mock.calls.map(([text]) => String(text)).join()).toContain(
					"OpenAI asked PodNotes to wait. Sending again at ",
				);
			} finally {
				setMessage.mockRestore();
				vi.useRealTimers();
			}
		});

		test("a provider that takes two hours to answer still gives a note", async () => {
			fakeWaits();
			try {
				providerMock.mockImplementation(
					() =>
						new Promise((resolve) => {
							setTimeout(
								() => resolve(Response.json({ text: "Slow." })),
								2 * 3_600_000,
							);
						}),
				);
				const plugin = createMockPlugin();

				await transcribe(plugin);

				expect(savedNote(plugin)).toBe("# Test Episode\n\nSlow.");
				expect(providerMock).toHaveBeenCalledOnce();
			} finally {
				vi.useRealTimers();
			}
		});

		test("unloading during a Retry-After wait cancels the run", async () => {
			vi.useFakeTimers();
			const setMessage = vi.spyOn(Notice.prototype, "setMessage");
			try {
				providerMock.mockImplementation(async () => rateLimited({ "retry-after": "30" }));
				const plugin = createMockPlugin();
				const service = new TranscriptionService(plugin);
				let settled = false;
				const pending = (
					service as unknown as {
						transcribeEpisode: (job: AudioJob) => Promise<void>;
					}
				)
					.transcribeEpisode(audioJob)
					.finally(() => {
						settled = true;
					});
				await vi.advanceTimersByTimeAsync(29_000);
				expect(providerMock).toHaveBeenCalledOnce();

				const messagesBeforeDispose = setMessage.mock.calls.length;
				service.dispose();
				await vi.advanceTimersByTimeAsync(0);

				expect(settled).toBe(true);
				await pending;
				await vi.advanceTimersByTimeAsync(60_000);
				expect(providerMock).toHaveBeenCalledOnce();
				expect(plugin.app.vault.create).not.toHaveBeenCalled();
				expect(setMessage).toHaveBeenCalledTimes(messagesBeforeDispose);
			} finally {
				setMessage.mockRestore();
				vi.useRealTimers();
			}
		});

		test("shows and logs none of the provider's own words, which can quote a private address", async () => {
			vi.useFakeTimers();
			const setMessage = vi.spyOn(Notice.prototype, "setMessage");
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				providerMock.mockImplementation(async () =>
					Response.json(
						{
							err_code: "Bad Request",
							err_msg: "Could not read https://private.example.com/feed/SENTINEL.mp3",
						},
						{ status: 400 },
					),
				);
				const plugin = createMockPlugin({
					provider: "deepgram",
					speakers: true,
					deepgramKey: "deepgram-key",
				});

				const pending = transcribe(plugin);
				await vi.runAllTimersAsync();
				await pending;

				const shown = setMessage.mock.calls.map(([message]) => String(message));
				expect(shown.at(-1)).toMatch(
					/\n\nTranscription failed: Deepgram could not transcribe this audio\.$/,
				);
				expect(consoleError).toHaveBeenCalled();
				const logged = consoleError.mock.calls.flatMap((args) =>
					args.map((arg) => (arg instanceof Error ? `${arg.stack}` : String(arg))),
				);
				for (const text of [...shown, ...noticeMessages, ...logged]) {
					expect(text).not.toContain("SENTINEL");
				}
			} finally {
				setMessage.mockRestore();
				consoleError.mockRestore();
				vi.useRealTimers();
			}
		});
	});

	describe("a Deepgram transcript", () => {
		const audio = new Uint8Array(2048).map((_, index) => (index * 31) % 251);
		const useDeepgram = (feeds?: ReturnType<typeof savedFeedRepository>) => {
			getEpisodeAudioBufferMock.mockResolvedValue({
				buffer: audio.buffer,
				extension: "mp3",
			});
			return createMockPlugin({
				provider: "deepgram",
				speakers: true,
				deepgramKey: "deepgram-key",
				feeds,
			});
		};
		const answers = deepgramAnswer([
			{ word: "hello", punctuated_word: "Hello", start: 1.2, end: 1.5, speaker: 1 },
			{ word: "there", punctuated_word: "there.", start: 1.5, end: 1.9, speaker: 1 },
			{ word: "hi", punctuated_word: "Hi!", start: 10.16, end: 10.5, speaker: 0 },
		]);
		const link = (time: string) =>
			`obsidian://podnotes?episodeName=Test%20Episode&url=https%3A%2F%2Fexample.com%2Ffeed.xml&time=${time}`;
		const LISTEN =
			"https://api.deepgram.com/v1/listen?model=nova-3&diarize=true&punctuate=true&smart_format=true&utterances=true";

		/** The one request a job sent, which must carry the audio and nothing of `secrets`. */
		const expectUpload = (...secrets: string[]) => {
			expect(providerMock).toHaveBeenCalledOnce();
			const [request] = providerMock.mock.calls[0];
			expect(request.contentType).toBe("audio/mp3");
			expect(sentBytes(request)).toEqual(audio);
			for (const secret of secrets) expect(sentText(request)).not.toContain(secret);
		};

		test("has a timestamp on each paragraph and numbers the speakers in the order they first speak", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const plugin = useDeepgram();

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(savedNote(plugin)).toBe(
				`# Test Episode\n\n[00:00:01](${link("1.2")}) **1:** Hello there.\n\n` +
					`[00:00:10](${link("10.16")}) **2:** Hi!`,
			);
		});

		test("with speaker labels off asks Deepgram for none, and the note names no speaker", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const plugin = createMockPlugin({ provider: "deepgram", deepgramKey: "deepgram-key" });

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(providerMock.mock.calls[0][0].url).toBe(
				LISTEN.replace("diarize=true", "diarize=false"),
			);
			expect(savedNote(plugin)).toBe(
				`# Test Episode\n\n[00:00:01](${link("1.2")}) Hello there.\n\n` +
					`[00:00:10](${link("10.16")}) Hi!`,
			);
		});

		test("a public episode goes by its address, and its audio is never loaded", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const plugin = useDeepgram(savedFeedRepository(publicFeed, [mockEpisode]));

			await transcribe(plugin);

			expect(getEpisodeAudioBufferMock).not.toHaveBeenCalled();
			expect(providerMock).toHaveBeenCalledOnce();
			const [request] = providerMock.mock.calls[0];
			expect(request.url).toBe(LISTEN);
			expect(request.method).toBe("POST");
			expect(request.headers).toEqual({ Authorization: "Token deepgram-key" });
			expect(request.contentType).toBe("application/json");
			expect(JSON.parse(new TextDecoder().decode(sentBytes(request)))).toEqual({
				url: "https://example.com/episode.mp3",
			});
			expect(savedNote(plugin)).toContain("**1:** Hello there.");
		});

		test("an episode with no saved feed is uploaded as the released request", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const plugin = useDeepgram();

			await transcribe(plugin);

			expectUpload();
			const [request] = providerMock.mock.calls[0];
			expect(request.url).toBe(LISTEN);
			expect(request.headers).toEqual({ Authorization: "Token deepgram-key" });
		});

		test("a private feed's episode is uploaded, and no request holds its address or its feed's", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const secretFeed = "https://private.example.com/feed/SUBSCRIBER-TOKEN.rss";
			const privateFeed: PodcastFeed = {
				...publicFeed,
				url: privateFeedPlaceholder("Test Podcast"),
				urlSecretId: "podnotes-feed-url-1",
			};
			const episode: Episode = {
				...mockEpisode,
				streamUrl: "https://cdn.example.com/SUBSCRIBER-TOKEN/episode.mp3",
				feedUrl: privateFeed.url,
			};
			const plugin = useDeepgram(
				savedFeedRepository(privateFeed, [episode], () => secretFeed),
			);

			await transcribe(plugin, episode);

			expectUpload("SUBSCRIBER-TOKEN", "cdn.example.com", "private.example.com");
		});

		test("an episode whose address carries a credential is uploaded, and no request holds the address", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const episode: Episode = {
				...mockEpisode,
				streamUrl: "https://cdn.example.com/episode.mp3?token=SIGNED-TOKEN",
			};
			const plugin = useDeepgram(savedFeedRepository(publicFeed, [episode]));

			await transcribe(plugin, episode);

			expectUpload("SIGNED-TOKEN", "cdn.example.com");
		});

		test.each([
			[
				"AWS",
				"X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=CRED&X-Amz-Signature=SIGNED",
			],
			[
				"Google Cloud",
				"X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=CRED&X-Goog-Signature=SIGNED",
			],
			["CloudFront", "Expires=1900000000&Signature=SIGNED&Key-Pair-Id=CRED"],
			["Azure", "sv=2024-11-04&se=2030-01-01&sp=r&sig=SIGNED"],
			["Akamai query token", "hdnts=exp=1900000000~acl=/*~hmac=SIGNED"],
			["Akamai cookie token", "hdnea=exp=1900000000~acl=/*~hmac=SIGNED"],
		])(
			"an episode whose address is a %s signed URL is uploaded, and no request holds the address",
			async (_, query) => {
				providerMock.mockImplementation(async () => Response.json(answers));
				const episode: Episode = {
					...mockEpisode,
					streamUrl: `https://cdn.example.com/episode.mp3?${query}`,
				};
				const plugin = useDeepgram(savedFeedRepository(publicFeed, [episode]));

				await transcribe(plugin, episode);

				expectUpload("SIGNED", "cdn.example.com");
			},
		);

		test("a public episode whose address has tracking parameters goes by its address", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const streamUrl =
				"https://cdn.example.com/episode.mp3?aid=rss_feed&feed=AbC123&updated=1700000000&utm_source=podcast";
			const episode: Episode = { ...mockEpisode, streamUrl };
			const plugin = useDeepgram(savedFeedRepository(publicFeed, [episode]));

			await transcribe(plugin, episode);

			expect(getEpisodeAudioBufferMock).not.toHaveBeenCalled();
			const [request] = providerMock.mock.calls[0];
			expect(JSON.parse(new TextDecoder().decode(sentBytes(request)))).toEqual({
				url: streamUrl,
			});
		});

		test("an episode on a private network is uploaded, and no request holds its address", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const episode: Episode = {
				...mockEpisode,
				streamUrl: "http://192.168.1.20/library/episode.mp3",
			};
			const plugin = useDeepgram(savedFeedRepository(publicFeed, [episode]));

			await transcribe(plugin, episode);

			expectUpload("192.168.1.20", "library");
		});

		test("an episode its saved feed does not list is uploaded, and no request holds its address", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const unlisted: Episode = {
				...mockEpisode,
				streamUrl: "https://elsewhere.example.com/episode.mp3",
			};
			const plugin = useDeepgram(savedFeedRepository(publicFeed, [mockEpisode]));

			await transcribe(plugin, unlisted);

			expectUpload("elsewhere.example.com");
		});

		test("a local file is uploaded, and no request holds its path", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const local: LocalEpisode = {
				title: "Interview",
				streamUrl: "app://f3a9/home/me/vault/Recordings/Interview.mp3?1700000000000",
				url: "[[Recordings/Interview.mp3]]",
				description: "",
				content: "",
				podcastName: "local file",
				filePath: "Recordings/Interview.mp3",
			};
			const plugin = useDeepgram(savedFeedRepository(publicFeed, [mockEpisode]));

			await transcribe(plugin, local);

			expectUpload("Recordings", "Interview", "app://", "vault");
		});

		test("an address Deepgram could not fetch is followed by one upload", async () => {
			providerMock.mockImplementation(async (request) =>
				request.contentType === "application/json"
					? Response.json(
							{
								err_code: "REMOTE_CONTENT_ERROR",
								err_msg:
									"The remote server hosting the media returned a client error: 403 Forbidden.",
							},
							{ status: 400 },
						)
					: Response.json(answers),
			);
			const plugin = useDeepgram(savedFeedRepository(publicFeed, [mockEpisode]));

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(providerMock.mock.calls.map(([request]) => request.contentType)).toEqual([
				"application/json",
				"audio/mp3",
			]);
			expect(sentBytes(providerMock.mock.calls[1][0])).toEqual(audio);
			expect(getEpisodeAudioBufferMock).toHaveBeenCalledOnce();
			expect(savedNote(plugin)).toContain("**1:** Hello there.");
		});

		test.each([
			[401, "Deepgram rejected the API key. Check it in the transcript settings."],
			[400, "Deepgram could not transcribe this audio."],
		])("a %i for a request by address is not followed by an upload", async (status, shown) => {
			providerMock.mockImplementation(async () =>
				Response.json({ err_code: "INVALID_AUTH", err_msg: "No." }, { status }),
			);
			const plugin = useDeepgram(savedFeedRepository(publicFeed, [mockEpisode]));

			await expect(finalNotice(plugin)).resolves.toBe(`Transcription failed: ${shown}`);

			expect(providerMock).toHaveBeenCalledOnce();
			expect(getEpisodeAudioBufferMock).not.toHaveBeenCalled();
			expect(plugin.app.vault.create).not.toHaveBeenCalled();
		});

		test("an answer without words writes no note", async () => {
			providerMock.mockImplementation(async () => Response.json(deepgramAnswer([])));
			const plugin = useDeepgram();

			await expect(finalNotice(plugin)).resolves.toBe(
				"Transcription failed: Deepgram found no speech in this episode.",
			);

			expect(plugin.app.vault.create).not.toHaveBeenCalled();
		});
	});

	describe("an ElevenLabs transcript", () => {
		const audio = new Uint8Array(2048).map((_, index) => (index * 17) % 239);
		const useElevenLabs = (
			overrides: { speakers?: boolean; feeds?: ReturnType<typeof savedFeedRepository> } = {},
		) => {
			getEpisodeAudioBufferMock.mockResolvedValue({
				buffer: audio.buffer,
				extension: "mp3",
			});
			return createMockPlugin({
				provider: "elevenlabs",
				elevenLabsKey: "elevenlabs-key",
				speakers: true,
				...overrides,
			});
		};
		const word = (text: string, start: number, end: number, speaker: string | null) => ({
			text,
			type: "word",
			start,
			end,
			speaker_id: speaker,
			logprob: -0.1,
		});
		const spacing = (start: number, end: number, speaker: string | null) => ({
			text: " ",
			type: "spacing",
			start,
			end,
			speaker_id: speaker,
		});
		const answers = {
			language_code: "eng",
			text: "Hello there. (laughter) Hi!",
			words: [
				word("Hello", 1.2, 1.5, "speaker_1"),
				spacing(1.5, 1.5, "speaker_1"),
				word("there.", 1.5, 1.9, "speaker_1"),
				{
					text: "(laughter)",
					type: "audio_event",
					start: 2,
					end: 3,
					speaker_id: "speaker_1",
				},
				word("Hi!", 10.16, 10.5, "speaker_0"),
			],
		};
		const failed = (status: number, code: string, message: string) =>
			Response.json({ detail: { code, message } }, { status });
		const link = (time: string) =>
			`obsidian://podnotes?episodeName=Test%20Episode&url=https%3A%2F%2Fexample.com%2Ffeed.xml&time=${time}`;
		const fields = async (request: RequestUrlParam) =>
			Object.fromEntries(
				[...(await sentForm(request))].filter(([, value]) => typeof value === "string"),
			);
		const uploaded = async (request: RequestUrlParam) =>
			new Uint8Array(await (await sentFile(request)).arrayBuffer());

		test("has a timestamp on each paragraph, numbers the speakers in the order they first speak, and leaves out sounds", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const plugin = useElevenLabs();

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(savedNote(plugin)).toBe(
				`# Test Episode\n\n[00:00:01](${link("1.2")}) **1:** Hello there.\n\n` +
					`[00:00:10](${link("10.16")}) **2:** Hi!`,
			);
		});

		test("a public episode goes by its address in one request without a file, and its audio is never loaded", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const plugin = useElevenLabs({ feeds: savedFeedRepository(publicFeed, [mockEpisode]) });

			await transcribe(plugin);

			expect(getEpisodeAudioBufferMock).not.toHaveBeenCalled();
			expect(providerMock).toHaveBeenCalledOnce();
			const [request] = providerMock.mock.calls[0];
			expect(request.url).toBe("https://api.elevenlabs.io/v1/speech-to-text");
			expect(request.method).toBe("POST");
			expect(request.headers).toEqual({ "xi-api-key": "elevenlabs-key" });
			expect([...(await sentForm(request))]).toEqual([
				["model_id", "scribe_v3"],
				["diarize", "true"],
				["timestamps_granularity", "word"],
				["tag_audio_events", "false"],
				["source_url", "https://example.com/episode.mp3"],
			]);
			expect(savedNote(plugin)).toContain("**1:** Hello there.");
		});

		test("a private feed's episode is uploaded to ElevenLabs, and no request holds its address or its feed's", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const secretFeed = "https://private.example.com/feed/SUBSCRIBER-TOKEN.rss";
			const privateFeed: PodcastFeed = {
				...publicFeed,
				url: privateFeedPlaceholder("Test Podcast"),
				urlSecretId: "podnotes-feed-url-1",
			};
			const episode: Episode = {
				...mockEpisode,
				streamUrl: "https://cdn.example.com/SUBSCRIBER-TOKEN/episode.mp3",
				feedUrl: privateFeed.url,
			};
			const plugin = useElevenLabs({
				feeds: savedFeedRepository(privateFeed, [episode], () => secretFeed),
			});

			await transcribe(plugin, episode);

			expect(providerMock).toHaveBeenCalledOnce();
			const [request] = providerMock.mock.calls[0];
			expect(await fields(request)).toEqual({
				model_id: "scribe_v3",
				diarize: "true",
				timestamps_granularity: "word",
				tag_audio_events: "false",
			});
			expect(await uploaded(request)).toEqual(audio);
			for (const secret of ["SUBSCRIBER-TOKEN", "cdn.example.com", "private.example.com"]) {
				expect(sentText(request)).not.toContain(secret);
			}
		});

		test("with speaker labels off asks ElevenLabs for none, and the note names no speaker", async () => {
			providerMock.mockImplementation(async () => Response.json(answers));
			const plugin = useElevenLabs({ speakers: false });

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect((await fields(providerMock.mock.calls[0][0])).diarize).toBe("false");
			expect(savedNote(plugin)).toBe(
				`# Test Episode\n\n[00:00:01](${link("1.2")}) Hello there.\n\n` +
					`[00:00:10](${link("10.16")}) Hi!`,
			);
		});

		test("an address ElevenLabs could not download is followed by one upload", async () => {
			providerMock.mockImplementation(async (request) =>
				(await sentForm(request)).has("source_url")
					? failed(
							400,
							"bad_request",
							"Failed to download the file from the provided URL: https://example.com/episode.mp3",
						)
					: Response.json(answers),
			);
			const plugin = useElevenLabs({ feeds: savedFeedRepository(publicFeed, [mockEpisode]) });

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(providerMock).toHaveBeenCalledTimes(2);
			expect(await uploaded(providerMock.mock.calls[1][0])).toEqual(audio);
			expect(getEpisodeAudioBufferMock).toHaveBeenCalledOnce();
			expect(savedNote(plugin)).toContain("**1:** Hello there.");
		});

		test.each([
			[
				"a rejected key",
				failed(401, "unauthorized", "Invalid API key"),
				"ElevenLabs rejected the API key. Check it in the transcript settings.",
			],
			[
				"a used-up quota",
				failed(401, "quota_exceeded", "This request exceeds your quota of 10000."),
				"Your ElevenLabs account is out of credit. Add credit there, then try again.",
			],
			[
				"a model the key may not use",
				failed(400, "unsupported_model", "Model scribe_v3 is not supported."),
				"ElevenLabs does not offer the scribe_v3 model to this API key.",
			],
			[
				"a request ElevenLabs could not read",
				failed(
					400,
					"bad_request",
					"The source_url https://example.com/episode.mp3 is invalid.",
				),
				"ElevenLabs could not transcribe this audio.",
			],
		])(
			"%s for a request by address is said in PodNotes' words and is not followed by an upload",
			async (_failure, response, shown) => {
				providerMock.mockImplementation(async () => response.clone());
				const plugin = useElevenLabs({
					feeds: savedFeedRepository(publicFeed, [mockEpisode]),
				});

				await expect(finalNotice(plugin)).resolves.toBe(`Transcription failed: ${shown}`);

				expect(providerMock).toHaveBeenCalledOnce();
				expect(getEpisodeAudioBufferMock).not.toHaveBeenCalled();
				expect(plugin.app.vault.create).not.toHaveBeenCalled();
			},
		);
	});

	describe("an OpenRouter transcript", () => {
		const TRANSCRIPTIONS = "https://openrouter.ai/api/v1/audio/transcriptions";
		const CATALOG = "https://openrouter.ai/api/v1/models?output_modalities=transcription";
		const audio = new Uint8Array(2048).map((_, index) => (index * 13) % 241);
		const useOpenRouter = (
			overrides: { model?: string; speakers?: boolean; feeds?: FeedRepository } = {},
		) => {
			getEpisodeAudioBufferMock.mockResolvedValue({ buffer: audio.buffer, extension: "mp3" });
			return createMockPlugin({
				provider: "openrouter",
				openRouterKey: "openrouter-key",
				speakers: true,
				...overrides,
			});
		};
		/** A word as OpenRouter's verbose_json lists it, with a speaker when one is given. */
		const word = (text: string, start: number, end: number, speaker?: number) => ({
			word: text,
			start,
			end,
			confidence: 0.99,
			...(speaker !== undefined && { speaker, speaker_label: `speaker_${speaker}` }),
		});
		const answers = {
			text: "Hello there. [laughter] Hi!",
			duration: 11,
			words: [
				word("Hello", 1.2, 1.5, 0),
				word("there.", 1.5, 1.9, 0),
				{ ...word("[laughter]", 2, 3, 0), type: "audio_event" },
				word("Hi!", 10.16, 10.5, 1),
			],
		};
		/** OpenRouter's public catalog, listing each model with its end date or null. */
		const catalog = (models: Record<string, string | null>) => ({
			data: Object.entries(models).map(([id, expiration_date]) => ({
				id,
				name: id,
				expiration_date,
				endpoints: ["/api/v1/audio/transcriptions"],
			})),
		});
		const EVERY_MODEL = catalog({
			"x-ai/grok-stt-2.0": null,
			"x-ai/grok-stt-1.0": "2026-11-15",
			"elevenlabs/scribe-v3": null,
			"microsoft/mai-transcribe-2.5": null,
			"mistralai/voxtral-mini-transcribe-3-1": null,
			"qwen/qwen3-asr-1.7b": null,
		});
		/** Answers the catalog with `listed`, and each transcription request with `answer`. */
		const openRouter = (
			answer: (request: RequestUrlParam) => Response | Promise<Response> = () =>
				Response.json(answers),
			listed: unknown = EVERY_MODEL,
		) =>
			providerMock.mockImplementation(async (request) =>
				request.url === CATALOG ? Response.json(listed) : answer(request),
			);
		/** The transcription requests the jobs sent, oldest first. */
		const sent = () =>
			providerMock.mock.calls
				.map(([request]) => request)
				.filter(({ url }) => url === TRANSCRIPTIONS);
		const catalogReads = () =>
			providerMock.mock.calls.filter(([request]) => request.url === CATALOG).length;
		const sentJson = (request: RequestUrlParam) =>
			JSON.parse(new TextDecoder().decode(sentBytes(request)));
		const fields = async (request: RequestUrlParam) =>
			Object.fromEntries(
				[...(await sentForm(request))].filter(([, value]) => typeof value === "string"),
			);
		const sentModel = async (request: RequestUrlParam) =>
			request.contentType === "application/json"
				? sentJson(request).model
				: (await sentForm(request)).get("model");
		const link = (time: string) =>
			`obsidian://podnotes?episodeName=Test%20Episode&url=https%3A%2F%2Fexample.com%2Ffeed.xml&time=${time}`;
		const labeled = `# Test Episode\n\n[00:00:01](${link("1.2")}) **1:** Hello there.\n\n[00:00:10](${link("10.16")}) **2:** Hi!`;
		const unlabeled = `# Test Episode\n\n[00:00:01](${link("1.2")}) Hello there.\n\n[00:00:10](${link("10.16")}) Hi!`;

		test("Grok STT 2.0, the recommended model, gets even a public episode as base64 JSON, routed to xAI and asked there for speaker labels", async () => {
			openRouter();
			const plugin = useOpenRouter({ feeds: savedFeedRepository(publicFeed, [mockEpisode]) });

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(getEpisodeAudioBufferMock).toHaveBeenCalledOnce();
			expect(sent()).toHaveLength(1);
			const [request] = sent();
			expect(request.method).toBe("POST");
			expect(request.headers).toEqual({ Authorization: "Bearer openrouter-key" });
			expect(request.contentType).toBe("application/json");
			expect(sentJson(request)).toEqual({
				model: "x-ai/grok-stt-2.0",
				input_audio: { data: Buffer.from(audio).toString("base64"), format: "mp3" },
				response_format: "verbose_json",
				timestamp_granularities: ["word", "segment"],
				provider: { only: ["xai"], options: { xai: { diarize: true } } },
			});
			expect(savedNote(plugin)).toBe(labeled);
		});

		test.each(["elevenlabs/scribe-v3", "microsoft/mai-transcribe-2.5"])(
			"%s gets an upload as multipart, asked for speaker labels beside the model",
			async (model) => {
				openRouter();
				const plugin = useOpenRouter({ model });

				await transcribe(plugin);

				expect(sent()).toHaveLength(1);
				const [request] = sent();
				expect(request.headers).toEqual({ Authorization: "Bearer openrouter-key" });
				expect(await fields(request)).toEqual({
					model,
					response_format: "verbose_json",
					"timestamp_granularities[]": "word",
					diarize: "true",
				});
				expect(new Uint8Array(await (await sentFile(request)).arrayBuffer())).toEqual(
					audio,
				);
				expect(savedNote(plugin)).toBe(labeled);
			},
		);

		test.each(["x-ai/grok-stt-2.0", "elevenlabs/scribe-v3", "microsoft/mai-transcribe-2.5"])(
			"with speaker labels off, %s is asked for none, and the note names no speaker",
			async (model) => {
				openRouter();
				const plugin = useOpenRouter({ model, speakers: false });

				await expect(finalNotice(plugin)).resolves.toBe(
					"Transcription completed and saved.",
				);

				expect(sent()).toHaveLength(1);
				expect(sentText(sent()[0])).not.toContain("diarize");
				expect(savedNote(plugin)).toBe(unlabeled);
			},
		);

		test.each(["elevenlabs/scribe-v3", "microsoft/mai-transcribe-2.5"])(
			"with speaker labels off, %s is still asked for word times, which OpenRouter sends only when asked",
			async (model) => {
				openRouter((request) =>
					Response.json(
						/timestamp_granularities|diarize/.test(sentText(request))
							? {
									...answers,
									words: answers.words.map(
										({ speaker: _speaker, speaker_label: _label, ...rest }) =>
											rest,
									),
								}
							: {
									text: answers.text,
									duration: 11,
									segments: [{ id: 0, start: 0, end: 11, text: answers.text }],
								},
					),
				);
				const plugin = useOpenRouter({ model, speakers: false });

				await expect(finalNotice(plugin)).resolves.toBe(
					"Transcription completed and saved.",
				);
				expect(savedNote(plugin)).toBe(unlabeled);
			},
		);

		test("Scribe v3 uploads the episode once when OpenRouter's provider cannot download its address", async () => {
			openRouter((request) =>
				request.contentType === "application/json"
					? Response.json(
							{
								error: {
									message:
										"Provider could not download input_audio.url; ensure it is publicly reachable and serves a supported audio file",
									code: 400,
								},
							},
							{ status: 400 },
						)
					: Response.json(answers),
			);
			const plugin = useOpenRouter({
				model: "elevenlabs/scribe-v3",
				feeds: savedFeedRepository(publicFeed, [mockEpisode]),
			});

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(sent().map(({ contentType }) => contentType === "application/json")).toEqual([
				true,
				false,
			]);
			expect(getEpisodeAudioBufferMock).toHaveBeenCalledOnce();
			expect(savedNote(plugin)).toBe(labeled);
		});

		test("Scribe v3 takes a public episode by its address in one request, and its audio is never loaded", async () => {
			openRouter();
			const plugin = useOpenRouter({
				model: "elevenlabs/scribe-v3",
				feeds: savedFeedRepository(publicFeed, [mockEpisode]),
			});

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(getEpisodeAudioBufferMock).not.toHaveBeenCalled();
			expect(sent()).toHaveLength(1);
			const [request] = sent();
			expect(request.headers).toEqual({ Authorization: "Bearer openrouter-key" });
			expect(request.contentType).toBe("application/json");
			expect(sentJson(request)).toEqual({
				model: "elevenlabs/scribe-v3",
				input_audio: { url: "https://example.com/episode.mp3", format: "mp3" },
				response_format: "verbose_json",
				timestamp_granularities: ["word"],
				diarize: true,
			});
			expect(savedNote(plugin)).toBe(labeled);
		});

		test.each([
			[1800, "by its address", true],
			[1801, "in parts it uploads", false],
		])(
			"Scribe v3 takes a public episode the feed says lasts %i s %s",
			async (duration, _, byAddress) => {
				openRouter();
				const episode: Episode = { ...mockEpisode, duration };
				const plugin = useOpenRouter({
					model: "elevenlabs/scribe-v3",
					feeds: savedFeedRepository(publicFeed, [episode]),
				});

				await expect(finalNotice(plugin, episode)).resolves.toBe(
					"Transcription completed and saved.",
				);

				expect(sent().map(({ contentType }) => contentType === "application/json")).toEqual(
					[byAddress],
				);
				expect(getEpisodeAudioBufferMock).toHaveBeenCalledTimes(byAddress ? 0 : 1);
			},
		);

		test("a 40 MB episode goes in parts of at most 18 MB and 1,800 s, one at a time, timed to the millisecond from the episode's start", async () => {
			const stream = MP3_STREAMS.mpeg1At96Kbps;
			const frames = Math.ceil(40_000_000 / stream.frameBytes);
			getEpisodeAudioBufferMock.mockResolvedValue({
				buffer: mp3Bytes(stream, frames).buffer,
				extension: "mp3",
			});
			const partBytes: number[] = [];
			openRouter((request) => {
				partBytes.push(
					Buffer.from(sentJson(request).input_audio.data, "base64").byteLength,
				);
				return Response.json({ words: [word(`Part ${partBytes.length}.`, 1, 1.5)] });
			});
			const plugin = createMockPlugin({
				provider: "openrouter",
				openRouterKey: "openrouter-key",
			});

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(partBytes.length).toBeGreaterThan(2);
			expect(partBytes.reduce((sum, bytes) => sum + bytes)).toBe(frames * stream.frameBytes);
			for (const bytes of partBytes) {
				expect(bytes).toBeLessThanOrEqual(18_000_000);
				expect(mp3Seconds(stream, bytes)).toBeLessThanOrEqual(1800);
			}
			// Each part's word is 1 s into it.
			const expected = partBytes.map(
				(_, index) =>
					Math.round((mp3Seconds(stream, sumOf(partBytes.slice(0, index))) + 1) * 1000) /
					1000,
			);
			const note = savedNote(plugin);
			const times = [...note.matchAll(/time=([\d.]+)\)/g)].map(([, time]) => time);
			expect(times).toEqual(expected.map(String));
			expect(note).toContain(`Part ${partBytes.length}.`);
		});

		describe("models without speaker labels", () => {
			const VOXTRAL = "mistralai/voxtral-mini-transcribe-3-1";
			const QWEN = "qwen/qwen3-asr-1.7b";
			/** Voxtral's verbose_json: timed segments and no words. */
			const segmentsAnswer = {
				text: "Hello there. Hi!",
				duration: 11,
				segments: [
					{ id: 0, start: 1.2, end: 1.9, text: " Hello there." },
					{ id: 1, start: 10.16, end: 10.5, text: " Hi!" },
				],
			};
			const wordsAnswer = {
				...answers,
				words: answers.words.map(({ speaker: _s, speaker_label: _l, ...rest }) => rest),
			};

			test.each([
				[
					VOXTRAL,
					"Voxtral Mini Transcribe 3.1",
					segmentsAnswer,
					{ model: VOXTRAL, response_format: "verbose_json" },
				],
				[
					QWEN,
					"Qwen3 ASR 1.7B",
					wordsAnswer,
					{
						model: QWEN,
						response_format: "verbose_json",
						"timestamp_granularities[]": "word",
					},
				],
			])(
				"%s gets the upload as its measured multipart request, and with speaker labels on the note is timed, unlabeled, and the notice says why",
				async (model, label, answer, expected) => {
					openRouter(() => Response.json(answer));
					const plugin = useOpenRouter({
						model,
						feeds: savedFeedRepository(publicFeed, [mockEpisode]),
					});

					await expect(finalNotice(plugin)).resolves.toBe(
						`Saved without speaker labels, because ${label} does not label speakers. These providers do: ElevenLabs, Deepgram, OpenRouter.`,
					);

					expect(sent()).toHaveLength(1);
					const [request] = sent();
					expect(request.headers).toEqual({ Authorization: "Bearer openrouter-key" });
					expect(await fields(request)).toEqual(expected);
					expect(new Uint8Array(await (await sentFile(request)).arrayBuffer())).toEqual(
						audio,
					);
					expect(savedNote(plugin)).toBe(unlabeled);
				},
			);

			test("Qwen's words, which it lists without punctuation, take their punctuation from its text", async () => {
				// Measured live: Qwen3 ASR keeps punctuation only in `text`.
				openRouter(() =>
					Response.json({
						text: "Hello there. Uh, it's re-running now. Hi!",
						duration: 11,
						words: [
							{ word: "Hello", start: 1.2, end: 1.5 },
							{ word: "there", start: 1.5, end: 1.9 },
							{ word: "Uh", start: 2, end: 2.2 },
							{ word: "it's", start: 2.2, end: 2.5 },
							{ word: "re", start: 2.5, end: 2.7 },
							{ word: "running", start: 2.7, end: 3 },
							{ word: "now", start: 3, end: 3.3 },
							{ word: "Hi", start: 10.16, end: 10.5 },
						],
					}),
				);
				const plugin = useOpenRouter({ model: QWEN, speakers: false });

				await expect(finalNotice(plugin)).resolves.toBe(
					"Transcription completed and saved.",
				);
				expect(savedNote(plugin)).toBe(
					`# Test Episode\n\n[00:00:01](${link("1.2")}) Hello there. Uh, it's re running now.\n\n[00:00:10](${link("10.16")}) Hi!`,
				);
			});

			test("Qwen's words keep taking punctuation from its text after a long stretch the words leave out", async () => {
				const said = "so we kept re running it Then it was running".split(" ");
				openRouter(() =>
					Response.json({
						text: "Um, uh, you know, like, I mean, honestly, okay, right, well, look, so we kept re-running it. Then it was running. Hi!",
						words: [
							...said.map((word, index) => ({
								word,
								start: 1.2 + index / 5,
								end: 1.4 + index / 5,
							})),
							{ word: "Hi", start: 10.16, end: 10.5 },
						],
					}),
				);
				const plugin = useOpenRouter({ model: QWEN, speakers: false });

				await transcribe(plugin);

				expect(savedNote(plugin)).toBe(
					`# Test Episode\n\n[00:00:01](${link("1.2")}) so we kept re running it. Then it was running.\n\n` +
						`[00:00:10](${link("10.16")}) Hi!`,
				);
			});

			test("Qwen's words split from one token of its text take its punctuation in place, not from where the pair comes again", async () => {
				const said = "Short term challenges remain Later short term we adapt".split(" ");
				openRouter(() =>
					Response.json({
						text: "Short-term challenges remain. Later, short term, we adapt.",
						words: said.map((word, index) => ({
							word,
							start: 1 + index / 5,
							end: 1.2 + index / 5,
						})),
					}),
				);
				const plugin = useOpenRouter({ model: QWEN, speakers: false });

				await transcribe(plugin);

				expect(savedNote(plugin)).toBe(
					`# Test Episode\n\n[00:00:01](${link("1")}) Short term challenges remain. Later, short term, we adapt.`,
				);
			});

			test("the last of the Qwen words split from one token of its text takes that token's punctuation", async () => {
				const said = "It was short term Then we left".split(" ");
				openRouter(() =>
					Response.json({
						text: "It was short-term. Then we left.",
						words: said.map((word, index) => ({
							word,
							start: 1 + index / 5,
							end: 1.2 + index / 5,
						})),
					}),
				);
				const plugin = useOpenRouter({ model: QWEN, speakers: false });

				await transcribe(plugin);

				expect(savedNote(plugin)).toBe(
					`# Test Episode\n\n[00:00:01](${link("1")}) It was short term. Then we left.`,
				);
			});

			test("a Qwen word its text says differently is not matched to a later token the next words do not follow", async () => {
				// The words say "And" where the text says "So", and "And" comes later, before "so".
				const said = "Right And the answer is yes And so the answer is no".split(" ");
				openRouter(() =>
					Response.json({
						text: "Right. So the answer is yes. And so, the answer is no.",
						words: said.map((word, index) => ({
							word,
							start: 1 + index / 5,
							end: 1.2 + index / 5,
						})),
					}),
				);
				const plugin = useOpenRouter({ model: QWEN, speakers: false });

				await transcribe(plugin);

				expect(savedNote(plugin)).toBe(
					`# Test Episode\n\n[00:00:01](${link("1")}) Right. And the answer is yes. And so, the answer is no.`,
				);
			});

			test.each([
				[
					"keeps every Qwen word as given when one has a symbol, an emoji, a quote or an end apostrophe",
					"Use C for systems. Hello, 1️⃣world! Say 'Hello world' about dogs. Done.",
					"Use C++ for systems Hello 1️⃣,world Say' Hello world about dogs’ Done",
					"Use C++ for systems Hello 1️⃣,world Say' Hello world about dogs’ Done",
				],
				[
					"restores single quotes around Qwen's words",
					"'Hello world.' It's done. Next.",
					"Hello world It's done Next",
					"'Hello world.' It's done. Next.",
				],
				[
					"adds no second quote or period to Qwen's words that already have them",
					'"Hello world." (Next)',
					'"Hello world." (Next)',
					'"Hello world." (Next)',
				],
				[
					"gives Qwen's words Chinese punctuation and dashes from its text",
					"你好。我们走吧！「好」 Wait— really",
					"你好 我们走吧 好 Wait really",
					"你好。 我们走吧！ 「好」 Wait— really",
				],
				[
					"keeps a run of Chinese marks together on one Qwen word",
					"「你好。」我们走吧！！",
					"你好 我们走吧",
					"「你好。」 我们走吧！！",
				],
				[
					"restores punctuation to Qwen's words with combining marks, as in Hindi",
					"Un cafe\u0301, merci. नमस्ते दुनिया। फिर मिलेंगे?",
					"Un cafe\u0301 merci नमस्ते दुनिया फिर मिलेंगे",
					"Un cafe\u0301, merci. नमस्ते दुनिया। फिर मिलेंगे?",
				],
				[
					"does not give a Qwen contraction the punctuation of a word spelled like it without the apostrophe",
					"Well, we'll see. Okay.",
					"we'll see Okay",
					"we'll see. Okay.",
				],
				[
					"gives Qwen's words Arabic punctuation from its text",
					"مرحبا، كيف حالك؟ أنا بخير؛ شكرا.",
					"مرحبا كيف حالك أنا بخير شكرا",
					"مرحبا، كيف حالك؟ أنا بخير؛ شكرا.",
				],
				[
					"adds nothing to Qwen's words when it lists quotes as entries of their own",
					'"Hello world." Next!',
					'" Hello world " Next',
					'" Hello world " Next',
				],
				[
					"adds nothing to Qwen's words when one starts with a mark the word before could take",
					'Hello, world! Hi… Next. 你好。再见 Say "yes" now',
					'Hello ,world Hi …Next 你好 。再见 Say" yes now',
					'Hello ,world Hi …Next 你好 。再见 Say" yes now',
				],
				[
					"adds nothing to Qwen's words when it lists a semicolon as an entry of its own",
					"Hello world; Next!",
					"Hello world ; Next",
					"Hello world ; Next",
				],
				[
					"adds nothing to Qwen's words when one already has punctuation before an emoji",
					"Hello world. Next!",
					"Hello world.🙂 Next",
					"Hello world.🙂 Next",
				],
				[
					"keeps every Qwen word as given when one has a comma or colon between letters",
					"Hello, world again! Helloworld, next. Time: now.",
					"Hello world,again Hello,world next Time:now",
					"Hello world,again Hello,world next Time:now",
				],
				[
					"restores punctuation after Qwen's numbers, amounts, times and percentages",
					"It rose 3.5, then $5 at 3:30. Then 5%. Of 1,000! Then -3.",
					"It rose 3.5 then $5 at 3:30 Then 5% Of 1,000 Then 3",
					// The note escapes "$" and "%", which start math and comments in Obsidian.
					"It rose 3.5, then \\$5 at 3:30. Then 5\\%. Of 1,000! Then 3.",
				],
				[
					"restores punctuation to Qwen's words when one of them holds a decimal point",
					"It rose 3.5 percent, then fell. Odd!",
					"It rose 3.5 percent then fell Odd",
					"It rose 3.5 percent, then fell. Odd!",
				],
			])("%s", async (_, text, said, note) => {
				openRouter(() =>
					Response.json({
						text,
						words: said.split(" ").map((word, index) => ({
							word,
							start: 1 + index / 5,
							end: 1.2 + index / 5,
						})),
					}),
				);
				const plugin = useOpenRouter({ model: QWEN, speakers: false });

				await transcribe(plugin);

				expect(savedNote(plugin)).toBe(
					`# Test Episode\n\n[00:00:01](${link("1")}) ${note}`,
				);
			});

			test("Voxtral's segments from two parts of at most 900 s become paragraphs timed from the episode's start", async () => {
				const stream = MP3_STREAMS.mpeg25At8Kbps;
				const plugin = useOpenRouter({ model: VOXTRAL, speakers: false });
				getEpisodeAudioBufferMock.mockResolvedValue({
					buffer: mp3Bytes(stream, Math.ceil(1500 / stream.frameSeconds)).buffer,
					extension: "mp3",
				});
				const partBytes: number[] = [];
				openRouter(async (request) => {
					partBytes.push((await sentFile(request)).size);
					const part = partBytes.length;
					return Response.json({
						text: `Part ${part} opens. Part ${part} ends.`,
						segments: [
							{ id: 0, start: 2.5, end: 6, text: ` Part ${part} opens.` },
							{ id: 1, start: 40, end: 43.25, text: ` Part ${part} ends.` },
						],
					});
				});

				await expect(finalNotice(plugin)).resolves.toBe(
					"Transcription completed and saved.",
				);

				expect(partBytes).toHaveLength(2);
				for (const bytes of partBytes) {
					expect(mp3Seconds(stream, bytes)).toBeLessThanOrEqual(900);
				}
				const second = mp3Seconds(stream, partBytes[0]);
				const note = savedNote(plugin);
				expect(
					[...note.matchAll(/time=([\d.]+)\) (.+)$/gm)].map(([, t, s]) => [t, s]),
				).toEqual([
					["2.5", "Part 1 opens."],
					["40", "Part 1 ends."],
					[`${Math.round((second + 2.5) * 1000) / 1000}`, "Part 2 opens."],
					[`${Math.round((second + 40) * 1000) / 1000}`, "Part 2 ends."],
				]);
			});

			test("an answer with neither words nor segments writes no note", async () => {
				openRouter(() => Response.json({ text: "Hello there.", duration: 11 }));
				const plugin = useOpenRouter({ model: VOXTRAL, speakers: false });

				await expect(finalNotice(plugin)).resolves.toBe(
					"Transcription failed: OpenRouter found no speech in this episode.",
				);

				expect(plugin.app.vault.create).not.toHaveBeenCalled();
			});
		});

		describe("speaker labels across the parts of an episode", () => {
			const stream = MP3_STREAMS.mpeg25At8KbpsCrcPadded;
			const VOICES = ["", "Ann", "Bob", "Cy"];
			const [ANN, BOB, CY] = [1, 2, 3];
			/** The stream's header with no CRC and no padding, then nothing: a frame of silence. */
			const SILENCE = [0xff, 0xe3, 0x18, 0xc0, ...Array<number>(68).fill(0)];
			/**
			 * Episode frames, start inclusive and end exclusive. 417 frames are 30.024 s, and the
			 * second part starts at frame 22,334, 1,608.048 s in.
			 */
			const TURNS = [
				{ voice: ANN, from: 0, to: 417 },
				{ voice: BOB, from: 417, to: 834 },
				{ voice: BOB, from: 22_500, to: 22_917 },
				{ voice: ANN, from: 22_917, to: 23_334 },
			];
			const episode = (turns = TURNS, frames = twoPartFrames) => ({
				buffer: voicedMp3Bytes(
					stream,
					frames,
					(frame) =>
						turns.find(({ from, to }) => frame >= from && frame < to)?.voice ?? 0,
				).buffer,
				extension: "mp3",
			});

			type Frame = { readonly index: number; readonly voice: number } | "silence";
			/** The frames of a request's audio. Throws at the first byte where no frame of the stream starts. */
			const framesOf = (bytes: Uint8Array): Frame[] => {
				const frames: Frame[] = [];
				const starts = (at: number, expected: readonly number[]) =>
					expected.every((byte, index) => bytes[at + index] === byte);
				for (let at = 0; at < bytes.length;) {
					if (starts(at, stream.header)) {
						const end = at + stream.frameBytes;
						frames.push({
							voice: bytes[end - 3],
							index: (bytes[end - 2] << 8) | bytes[end - 1],
						});
						at = end;
					} else if (starts(at, SILENCE)) {
						frames.push("silence");
						at += SILENCE.length;
					} else {
						throw new Error(`No frame of the stream starts at byte ${at}.`);
					}
				}
				return frames;
			};
			const sentAudio = async (request: RequestUrlParam): Promise<Uint8Array> =>
				request.contentType === "application/json"
					? Buffer.from(sentJson(request).input_audio.data, "base64")
					: new Uint8Array(await (await sentFile(request)).arrayBuffer());
			/**
			 * Answers as a model that hears who speaks in each frame: a word for each turn,
			 * named for its voice, with labels numbered in the order voices first speak in this request.
			 */
			const heard = (frames: readonly Frame[]) => {
				const labels = new Map<number, number>();
				const words: ReturnType<typeof word>[] = [];
				let voiceBefore = 0;
				frames.forEach((frame, at) => {
					const voice = frame === "silence" ? 0 : frame.voice;
					const [start, end] = [at, at + 1].map((n) => n * stream.frameSeconds);
					if (voice !== 0 && voice === voiceBefore) words[words.length - 1].end = end;
					else if (voice !== 0) {
						if (!labels.has(voice)) labels.set(voice, labels.size);
						words.push(word(VOICES[voice], start, end, labels.get(voice)));
					}
					voiceBefore = voice;
				});
				return { words };
			};
			/** OpenRouter answering each request as `heard` does, and the reel with `reel` when given. */
			const hearing = (reel?: (frames: readonly Frame[]) => Response) =>
				openRouter(async (request) => {
					const frames = framesOf(await sentAudio(request));
					const isReel = frames.length * stream.frameSeconds < 60;
					return isReel && reel ? reel(frames) : Response.json(heard(frames));
				});
			const spoken = (note: string) =>
				[...note.matchAll(/\*\*(\d+):\*\* (\w+)/g)].map(([, n, text]) => `${n} ${text}`);
			const grok = () =>
				createMockPlugin({
					provider: "openrouter",
					openRouterKey: "openrouter-key",
					speakers: true,
				});
			const UNMATCHED =
				"OpenRouter transcribed this episode in 2 parts. Speakers not matched across parts got new numbers, so one person can have more than one.";

			test("Grok STT 2.0 numbers each voice once across two parts that label them in the other order", async () => {
				getEpisodeAudioBufferMock.mockResolvedValue(episode());
				hearing();
				const plugin = grok();

				const notice = await finalNotice(plugin);

				expect(spoken(savedNote(plugin))).toEqual(["1 Ann", "2 Bob", "2 Bob", "1 Ann"]);
				expect(notice).toBe("Transcription completed and saved.");
				expect(sent()).toHaveLength(3);
			});

			test("the reel is the stream's own frames, 9 s from 0.2 s into each voice's longest turn in each part, with 1.5 s of silent frames between clips", async () => {
				getEpisodeAudioBufferMock.mockResolvedValue(episode());
				hearing();

				await transcribe(grok());

				expect(sent()).toHaveLength(3);
				const reel = framesOf(await sentAudio(sent()[2]));
				// A run of silent frames has no first index.
				const indexes = reel.map((frame) => (frame === "silence" ? -1 : frame.index));
				const runs: { first: number; frames: number }[] = [];
				indexes.forEach((index, at) => {
					const previous = indexes[at - 1];
					const follows =
						at > 0 && (index === -1 ? previous === -1 : index === previous + 1);
					if (follows) runs[runs.length - 1].frames++;
					else runs.push({ first: index, frames: 1 });
				});
				const gapFrames = Math.ceil(1.5 / stream.frameSeconds);
				expect(runs.map(({ first, frames }) => (first === -1 ? frames : "clip"))).toEqual([
					"clip",
					gapFrames,
					"clip",
					gapFrames,
					"clip",
					gapFrames,
					"clip",
				]);
				// 0.2 s is 2.8 frames, so each clip starts at the third frame of its turn and holds 125.
				const clips = runs
					.filter(({ first }) => first !== -1)
					.map(({ first, frames }) => [first, frames])
					.sort(([a], [b]) => a - b);
				expect(clips).toEqual(TURNS.map(({ from }) => [from + 3, 125]));
				expect(reel.length * stream.frameSeconds).toBeCloseTo(
					4 * 9 + 3 * gapFrames * 0.072,
					6,
				);
			});

			test("a voice's clip comes from its speech, not from a silence between two of its words", async () => {
				// Ann says one 0.216 s word, is silent for 29.808 s, then talks for 5.04 s. One turn
				// across the silence would clip 9 s of it from 0.2 s in.
				getEpisodeAudioBufferMock.mockResolvedValue(
					episode([
						{ voice: ANN, from: 0, to: 3 },
						{ voice: ANN, from: 417, to: 487 },
						{ voice: BOB, from: 487, to: 904 },
						{ voice: BOB, from: 22_500, to: 22_917 },
						{ voice: ANN, from: 22_917, to: 23_334 },
					]),
				);
				hearing();
				const plugin = grok();

				const notice = await finalNotice(plugin);

				const labels = spoken(savedNote(plugin));
				expect(new Set(labels.filter((label) => label.endsWith("Ann")))).toEqual(
					new Set(["1 Ann"]),
				);
				expect(new Set(labels.filter((label) => label.endsWith("Bob")))).toEqual(
					new Set(["2 Bob"]),
				);
				expect(notice).toBe("Transcription completed and saved.");
			});

			test("short pauses between a voice's words keep them one turn, long enough for a clip", async () => {
				// Every voice talks in words of 1.008 s with 0.288 s between them.
				const words = (voice: number, from: number, to: number) =>
					Array.from({ length: Math.floor((to - from) / 18) }, (_, n) => ({
						voice,
						from: from + n * 18,
						to: from + n * 18 + 14,
					}));
				getEpisodeAudioBufferMock.mockResolvedValue(
					episode(TURNS.flatMap(({ voice, from, to }) => words(voice, from, to))),
				);
				hearing();
				const plugin = grok();

				const notice = await finalNotice(plugin);

				expect(notice).toBe("Transcription completed and saved.");
				expect(sent()).toHaveLength(3);
			});

			test("a voice whose turns are all under 2.6 s gets no clip, keeps its own number, and the notice says unmatched speakers got new numbers", async () => {
				// Cy speaks 2.016 s, after Ann in the second part.
				getEpisodeAudioBufferMock.mockResolvedValue(
					episode([...TURNS, { voice: CY, from: 23_334, to: 23_362 }]),
				);
				hearing();
				const plugin = grok();

				const notice = await finalNotice(plugin);

				expect(spoken(savedNote(plugin))).toEqual([
					"1 Ann",
					"2 Bob",
					"2 Bob",
					"1 Ann",
					"3 Cy",
				]);
				expect(notice).toBe(UNMATCHED);
				expect(sent()).toHaveLength(3);
				const reelVoices = framesOf(await sentAudio(sent()[2])).map((frame) =>
					frame === "silence" ? 0 : frame.voice,
				);
				expect(new Set(reelVoices)).toEqual(new Set([0, ANN, BOB]));
			});

			test("a clip the reel answer gives no words keeps its own number, though one speaker talks in the clips on both sides of it", async () => {
				// Clips go most talk first: Ann in the first part, Cy, then Ann in the second.
				getEpisodeAudioBufferMock.mockResolvedValue(
					episode([
						{ voice: ANN, from: 0, to: 417 },
						{ voice: CY, from: 22_500, to: 22_778 },
						{ voice: ANN, from: 22_778, to: 22_917 },
					]),
				);
				hearing((frames) =>
					Response.json(
						heard(
							frames.map((frame) =>
								frame !== "silence" && frame.voice === CY ? "silence" : frame,
							),
						),
					),
				);
				const plugin = grok();

				const notice = await finalNotice(plugin);

				expect(sent()).toHaveLength(3);
				expect(spoken(savedNote(plugin))).toEqual(["1 Ann", "2 Cy", "1 Ann"]);
				expect(notice).toBe(UNMATCHED);
			});

			test("a reel OpenRouter refuses keeps the parts' labels, saves the note and says unmatched speakers got new numbers", async () => {
				getEpisodeAudioBufferMock.mockResolvedValue(episode());
				hearing(() =>
					Response.json(
						{ error: { message: "Invalid audio SENTINEL", code: 400 } },
						{ status: 400 },
					),
				);
				const plugin = grok();

				await expect(finalNotice(plugin)).resolves.toBe(UNMATCHED);

				expect(sent()).toHaveLength(3);
				expect(spoken(savedNote(plugin))).toEqual(["1 Ann", "2 Bob", "3 Bob", "4 Ann"]);
			});

			test.each(["elevenlabs/scribe-v3", "microsoft/mai-transcribe-2.5"])(
				"%s sends no reel: labels from two parts never name the same speaker, and the notice says unmatched speakers got new numbers",
				async (model) => {
					getEpisodeAudioBufferMock.mockResolvedValue(episode());
					hearing();
					const plugin = createMockPlugin({
						provider: "openrouter",
						openRouterKey: "openrouter-key",
						speakers: true,
						model,
					});

					await expect(finalNotice(plugin)).resolves.toBe(UNMATCHED);

					expect(sent()).toHaveLength(2);
					expect(spoken(savedNote(plugin))).toEqual(["1 Ann", "2 Bob", "3 Bob", "4 Ann"]);
				},
			);

			test("with speaker labels off, Grok STT 2.0 sends no reel, even when its answers label speakers", async () => {
				getEpisodeAudioBufferMock.mockResolvedValue(episode());
				hearing();
				const plugin = createMockPlugin({
					provider: "openrouter",
					openRouterKey: "openrouter-key",
					speakers: false,
				});

				await expect(finalNotice(plugin)).resolves.toBe(
					"Transcription completed and saved.",
				);

				expect(sent()).toHaveLength(2);
				expect(savedNote(plugin)).not.toContain("**");
			});

			test("an episode in one part sends no reel", async () => {
				getEpisodeAudioBufferMock.mockResolvedValue(episode(TURNS, 834));
				hearing();
				const plugin = grok();

				await expect(finalNotice(plugin)).resolves.toBe(
					"Transcription completed and saved.",
				);

				expect(sent()).toHaveLength(1);
				expect(spoken(savedNote(plugin))).toEqual(["1 Ann", "2 Bob"]);
			});
		});

		test("speaker labels asked for and none returned, as from a route that ignores the option, saves the note and says so", async () => {
			openRouter(() =>
				Response.json({ words: [word("Hello", 1.2, 1.5), word("there.", 1.5, 1.9)] }),
			);
			const plugin = useOpenRouter();

			await expect(finalNotice(plugin)).resolves.toBe(
				"Saved without speaker labels, because Grok STT 2.0 returned none.",
			);

			expect(savedNote(plugin)).toBe(
				`# Test Episode\n\n[00:00:01](${link("1.2")}) Hello there.`,
			);
		});

		test.each<[name: string, status: number, message: string, shown: string]>([
			[
				"402",
				402,
				"Insufficient credits. Add more using https://openrouter.ai/settings/credits SENTINEL",
				"Your OpenRouter account is out of credit. Add credit there, then try again.",
			],
			[
				"404 for a model no route of which meets the account's privacy settings",
				404,
				"No endpoints found matching your data policy (Zero data retention). Configure: https://openrouter.ai/settings/privacy SENTINEL",
				"OpenRouter does not offer the x-ai/grok-stt-2.0 model under your OpenRouter privacy settings. Change them there, or choose another model in the transcript settings.",
			],
			[
				"404",
				404,
				"No endpoints found for x-ai/grok-stt-2.0. SENTINEL",
				"OpenRouter does not offer the x-ai/grok-stt-2.0 model to this API key.",
			],
			[
				"401",
				401,
				"No cookie auth credentials found SENTINEL",
				"OpenRouter rejected the API key. Check it in the transcript settings.",
			],
		])(
			"a %s is said in PodNotes' words, with none of OpenRouter's, and no other part is sent",
			async (_name, status, message, shown) => {
				getEpisodeAudioBufferMock.mockResolvedValue(twoPartAudio());
				openRouter(() => Response.json({ error: { message, code: status } }, { status }));
				const plugin = createMockPlugin({
					provider: "openrouter",
					openRouterKey: "openrouter-key",
				});

				await expect(finalNotice(plugin)).resolves.toBe(`Transcription failed: ${shown}`);

				expect(sent()).toHaveLength(1);
				expect(plugin.app.vault.create).not.toHaveBeenCalled();
			},
		);

		test("a chosen model the catalog no longer lists runs the recommended one, and the notice says so", async () => {
			openRouter(
				undefined,
				catalog({ "x-ai/grok-stt-2.0": null, "microsoft/mai-transcribe-2.5": null }),
			);
			const plugin = useOpenRouter({ model: "elevenlabs/scribe-v3" });

			await expect(finalNotice(plugin)).resolves.toBe(
				"OpenRouter no longer offers ElevenLabs Scribe v3, so PodNotes used Grok STT 2.0.",
			);

			expect(await Promise.all(sent().map(sentModel))).toEqual(["x-ai/grok-stt-2.0"]);
		});

		test("a model whose end date has come is skipped, and the next one is recommended", async () => {
			const today = new Date().toISOString().slice(0, 10);
			openRouter(
				undefined,
				catalog({
					"x-ai/grok-stt-2.0": today,
					"elevenlabs/scribe-v3": null,
					"microsoft/mai-transcribe-2.5": null,
				}),
			);
			const plugin = useOpenRouter();

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(await Promise.all(sent().map(sentModel))).toEqual(["elevenlabs/scribe-v3"]);
		});

		test("a catalog that cannot be read leaves every model offered, and the next job reads it again", async () => {
			let reads = 0;
			providerMock.mockImplementation(async (request) => {
				if (request.url !== CATALOG) return Response.json(answers);
				return ++reads === 1
					? new Response("", { status: 503 })
					: Response.json(catalog({ "x-ai/grok-stt-2.0": null }));
			});
			const plugin = useOpenRouter({ model: "elevenlabs/scribe-v3" });

			await transcribe(plugin);
			await transcribe(plugin);

			expect(reads).toBe(2);
			expect(await Promise.all(sent().map(sentModel))).toEqual([
				"elevenlabs/scribe-v3",
				"x-ai/grok-stt-2.0",
			]);
		});

		test("the catalog is read again once the lifetime OpenRouter gave it ends", async () => {
			vi.useFakeTimers({ toFake: ["Date"] });
			try {
				providerMock.mockImplementation(async (request) =>
					request.url === CATALOG
						? Response.json(EVERY_MODEL, {
								headers: { "cache-control": "public, max-age=120", age: "20" },
							})
						: Response.json(answers),
				);
				const plugin = useOpenRouter();

				await transcribe(plugin);
				vi.setSystemTime(Date.now() + 99_000);
				await transcribe(plugin);
				expect(catalogReads()).toBe(1);

				vi.setSystemTime(Date.now() + 1000);
				await transcribe(plugin);
				expect(catalogReads()).toBe(2);
				expect(sent()).toHaveLength(3);
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe("an OpenAI-compatible server transcript", () => {
		const SERVER = "http://localhost:8000/v1";
		const ENDPOINT = "http://localhost:8000/v1/audio/transcriptions";
		const MODEL = "whisper-large-v3-turbo";
		const audio = new Uint8Array(2048).map((_, index) => (index * 19) % 233);
		const useServer = (
			overrides: Partial<NonNullable<Parameters<typeof createMockPlugin>[0]>> = {},
		) => {
			getEpisodeAudioBufferMock.mockResolvedValue({ buffer: audio.buffer, extension: "mp3" });
			return createMockPlugin({
				provider: "openai-compatible",
				serverUrl: SERVER,
				model: MODEL,
				openAIKey: "",
				...overrides,
			});
		};
		/** OpenAI's verbose_json, with word and segment times. */
		const verbose = {
			task: "transcribe",
			language: "english",
			duration: 11,
			text: "Hello there. Hi!",
			words: [
				{ word: "Hello", start: 1.2, end: 1.5 },
				{ word: "there.", start: 1.5, end: 1.9 },
				{ word: "Hi!", start: 10.16, end: 10.5 },
			],
			segments: [
				{ id: 0, start: 1, end: 1.9, text: " Hello there." },
				{ id: 1, start: 10, end: 10.5, text: " Hi!" },
			],
		};
		/** What OpenAI's gpt-transcribe answers when asked for verbose_json. */
		const verboseRefused = () =>
			Response.json(
				{
					error: {
						message:
							"response_format 'verbose_json' is not compatible with model 'gpt-transcribe'. Use 'json' or 'text' instead.",
						type: "invalid_request_error",
						param: "response_format",
						code: "unsupported_value",
					},
				},
				{ status: 400 },
			);
		const link = (time: string) =>
			`obsidian://podnotes?episodeName=Test%20Episode&url=https%3A%2F%2Fexample.com%2Ffeed.xml&time=${time}`;
		const timedNote =
			`# Test Episode\n\n[00:00:01](${link("1.2")}) Hello there.\n\n` +
			`[00:00:10](${link("10.16")}) Hi!`;
		/** Each field of a request's form, with the file as its bytes. */
		const fields = async (request: RequestUrlParam) =>
			Promise.all(
				[...(await sentForm(request))].map(async ([name, value]) => [
					name,
					typeof value === "string" ? value : new Uint8Array(await value.arrayBuffer()),
				]),
			);
		/** A server that, like many, refuses a request over 25 MB with a 413. */
		const upTo25MB =
			(answer: (request: RequestUrlParam) => Promise<Response>) =>
			async (request: RequestUrlParam) =>
				sentBytes(request).byteLength > 25_000_000
					? new Response("Request Entity Too Large", { status: 413 })
					: answer(request);
		const responseFormat = async (request: RequestUrlParam) =>
			(await sentForm(request)).get("response_format");

		test("sends one multipart request for word and segment times with the key, and times each paragraph", async () => {
			providerMock.mockImplementation(async () => Response.json(verbose));
			const plugin = useServer({ openAICompatibleKey: "server-key" });

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(providerMock).toHaveBeenCalledOnce();
			const [request] = providerMock.mock.calls[0];
			expect(request.url).toBe(ENDPOINT);
			expect(request.method).toBe("POST");
			expect(request.headers).toEqual({ Authorization: "Bearer server-key" });
			expect(await fields(request)).toEqual([
				["model", MODEL],
				["file", audio],
				["response_format", "verbose_json"],
				["timestamp_granularities[]", "word"],
				["timestamp_granularities[]", "segment"],
			]);
			expect(savedNote(plugin)).toBe(timedNote);
		});

		test("joins a Whisper word list, whose words carry their own leading space, back into its words", async () => {
			// Measured live: whisper-large-v3-turbo lists "sci-fi" as " sci" and "-fi".
			providerMock.mockImplementation(async () =>
				Response.json({
					text: " only see sci-fi as cultural criticism. Hi!",
					words: [
						{ word: " only", start: 1.2, end: 1.4 },
						{ word: " see", start: 1.4, end: 1.6 },
						{ word: " sci", start: 1.6, end: 1.8 },
						{ word: "-fi", start: 1.8, end: 2 },
						{ word: " as", start: 2, end: 2.1 },
						{ word: " cultural", start: 2.1, end: 2.5 },
						{ word: " criticism.", start: 2.5, end: 3 },
						{ word: " Hi!", start: 10.16, end: 10.5 },
					],
				}),
			);
			const plugin = useServer();

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");
			expect(savedNote(plugin)).toBe(
				`# Test Episode\n\n[00:00:01](${link("1.2")}) only see sci-fi as cultural criticism.\n\n` +
					`[00:00:10](${link("10.16")}) Hi!`,
			);
		});

		test("with no key selected, runs and sends no Authorization header", async () => {
			providerMock.mockImplementation(async () => Response.json(verbose));
			const plugin = useServer();

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(providerMock).toHaveBeenCalledOnce();
			expect(providerMock.mock.calls[0][0].headers).toEqual({});
		});

		test.each([
			"https://api.groq.com/openai/v1",
			"https://api.groq.com/openai/v1//",
			"  https://api.groq.com/openai/v1/audio/transcriptions/ ",
		])("the address %j sends to the server's transcriptions endpoint", async (serverUrl) => {
			providerMock.mockImplementation(async () => Response.json(verbose));

			await transcribe(useServer({ serverUrl }));

			expect(providerMock.mock.calls.map(([request]) => request.url)).toEqual([
				"https://api.groq.com/openai/v1/audio/transcriptions",
			]);
		});

		test.each([
			"https://example.test/v1?api_key=a%2Fb&x=1",
			"https://example.test/v1/?api_key=a%2Fb&x=1",
			"https://example.test/v1/audio/transcriptions?api_key=a%2Fb&x=1",
		])("the address %j keeps its query after the transcriptions path", async (serverUrl) => {
			providerMock.mockImplementation(async () => Response.json(verbose));

			await transcribe(useServer({ serverUrl }));

			expect(providerMock.mock.calls.map(([request]) => request.url)).toEqual([
				"https://example.test/v1/audio/transcriptions?api_key=a%2Fb&x=1",
			]);
		});

		test.each([
			"http://localhost:8000/v1",
			"http://127.0.0.1:8080/v1",
			"http://192.168.1.20:9000/v1",
		])("a server on this machine or a private network at %s is reached", async (serverUrl) => {
			providerMock.mockImplementation(async () => Response.json(verbose));
			const plugin = useServer({ serverUrl });

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(providerMock.mock.calls.map(([request]) => request.url)).toEqual([
				`${serverUrl}/audio/transcriptions`,
			]);
		});

		test("a server that refuses verbose_json is asked once more for json, and the note is untimed", async () => {
			providerMock.mockImplementation(async (request) =>
				(await responseFormat(request)) === "verbose_json"
					? verboseRefused()
					: Response.json({ text: "Hello there. Hi!" }),
			);
			const plugin = useServer();

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(providerMock).toHaveBeenCalledTimes(2);
			const [, retry] = providerMock.mock.calls.map(([request]) => request);
			expect(await fields(retry)).toEqual([
				["model", MODEL],
				["file", audio],
				["response_format", "json"],
			]);
			expect(savedNote(plugin)).toBe("# Test Episode\n\nHello there. Hi!");
		});

		test("a server that refuses json too is not asked a third time", async () => {
			providerMock.mockImplementation(async () => verboseRefused());
			const plugin = useServer();

			await expect(finalNotice(plugin)).resolves.toBe(
				"Transcription failed: OpenAI-compatible server did not answer in a format PodNotes reads.",
			);
			expect(providerMock).toHaveBeenCalledTimes(2);
		});

		test("after a server refuses verbose_json, the episode's next part is sent once, as json", async () => {
			const plugin = useServer();
			const stream = MP3_STREAMS.mpeg1At96Kbps;
			const frames = Math.ceil(30_000_000 / stream.frameBytes);
			getEpisodeAudioBufferMock.mockResolvedValue({
				buffer: mp3Bytes(stream, frames).buffer,
				extension: "mp3",
			});
			providerMock.mockImplementation(
				upTo25MB(async (request) =>
					(await responseFormat(request)) === "verbose_json"
						? verboseRefused()
						: Response.json({ text: "Hello there." }),
				),
			);

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			const [, ...requests] = providerMock.mock.calls.map(([request]) => request);
			const formats = await Promise.all(requests.map(responseFormat));
			const sizes = await Promise.all(
				requests.map(async (request) => (await sentFile(request)).size),
			);
			expect(formats).toEqual(["verbose_json", "json", "json"]);
			expect(sizes[1]).toBe(sizes[0]);
			expect(sizes[1] + sizes[2]).toBe(frames * stream.frameBytes);
		});

		test("an episode goes whole to a server that takes it, whatever its size", async () => {
			const plugin = useServer();
			const buffer = mp3Bytes(MP3_STREAMS.mpeg1At96Kbps, 110_000).buffer;
			expect(buffer.byteLength).toBeGreaterThan(30_000_000);
			getEpisodeAudioBufferMock.mockResolvedValue({ buffer, extension: "mp3" });
			providerMock.mockImplementation(async () => Response.json(verbose));

			await expect(finalNotice(plugin)).resolves.toBe("Transcription completed and saved.");

			expect(providerMock).toHaveBeenCalledOnce();
			expect((await sentFile(providerMock.mock.calls[0][0])).size).toBe(buffer.byteLength);
		});

		test("an MP3 whose tag alone is over the server's limit fails instead of splitting forever", async () => {
			const plugin = useServer();
			const tagBytes = 20 * 1024 * 1024;
			const frames = mp3Bytes(MP3_STREAMS.mpeg1At96Kbps, 1000);
			const tagged = new Uint8Array(10 + tagBytes + frames.length);
			tagged.set([0x49, 0x44, 0x33, 3, 0, 0]);
			tagged.set(
				[21, 14, 7, 0].map((shift) => (tagBytes >> shift) & 0x7f),
				6,
			);
			tagged.set(frames, 10 + tagBytes);
			getEpisodeAudioBufferMock.mockResolvedValue({
				buffer: tagged.buffer,
				extension: "mp3",
			});
			providerMock.mockImplementation(async () => new Response("", { status: 413 }));

			await expect(finalNotice(plugin)).resolves.toBe(
				"Transcription failed: OpenAI-compatible server refused this audio as too large.",
			);
			expect(providerMock).toHaveBeenCalledOnce();
		});

		test("a server that refuses even a small upload as too large fails the job", async () => {
			const plugin = useServer();
			providerMock.mockImplementation(async () => new Response("", { status: 413 }));

			await expect(finalNotice(plugin)).resolves.toBe(
				"Transcription failed: OpenAI-compatible server refused this audio as too large.",
			);
			expect(providerMock).toHaveBeenCalledOnce();
		});

		test("a part with no speech keeps the episode's other parts timed", async () => {
			const plugin = useServer();
			const stream = MP3_STREAMS.mpeg1At96Kbps;
			getEpisodeAudioBufferMock.mockResolvedValue({
				buffer: mp3Bytes(stream, Math.ceil(30_000_000 / stream.frameBytes)).buffer,
				extension: "mp3",
			});
			let part = 0;
			providerMock.mockImplementation(
				upTo25MB(async () =>
					part++ === 0
						? Response.json({ task: "transcribe", text: "", words: [], segments: [] })
						: Response.json(verbose),
				),
			);

			await transcribe(plugin);

			expect(part).toBe(2);
			expect(savedNote(plugin)).toMatch(/^\[\d\d:\d\d:\d\d\]\(obsidian:\/\/podnotes/m);
		});

		test("a verbose_json answer with text and no times keeps its text", async () => {
			providerMock.mockImplementation(async () =>
				Response.json({
					task: "transcribe",
					text: "Hello there.",
					words: [],
					segments: [],
				}),
			);
			const plugin = useServer();

			await transcribe(plugin);

			expect(savedNote(plugin)).toContain("Hello there.");
		});

		test("an address with a user name and password sends nothing and names no part of it", async () => {
			const plugin = useServer({ serverUrl: "http://review:SECRET@127.0.0.1:8000/v1" });

			const notice = await finalNotice(plugin);

			expect(providerMock).not.toHaveBeenCalled();
			expect(notice).not.toContain("SECRET");
			expect(notice).toBe(
				"Transcription failed: Enter the address of your OpenAI-compatible server, starting with http:// or https:// and with no user name or password, in the transcript settings.",
			);
		});

		test("words a server lists without punctuation take their punctuation from its text", async () => {
			providerMock.mockImplementation(async () =>
				Response.json({
					...verbose,
					words: verbose.words.map((word) => ({
						...word,
						word: word.word.replace(/[.!]/, ""),
					})),
				}),
			);
			const plugin = useServer();

			await transcribe(plugin);

			expect(savedNote(plugin)).toBe(timedNote);
		});

		test("words keep taking punctuation from the text after a long stretch the words leave out and a word they split", async () => {
			const said = "so we kept re running it Then it was running".split(" ");
			providerMock.mockImplementation(async () =>
				Response.json({
					text: "Um, uh, you know, like, I mean, honestly, okay, right, well, look, so we kept re-running it. Then it was running. Hi!",
					words: [
						...said.map((word, index) => ({
							word,
							start: 1.2 + index / 5,
							end: 1.4 + index / 5,
						})),
						{ word: "Hi", start: 10.16, end: 10.5 },
					],
				}),
			);
			const plugin = useServer();

			await transcribe(plugin);

			expect(savedNote(plugin)).toBe(
				`# Test Episode\n\n[00:00:01](${link("1.2")}) so we kept re running it. Then it was running.\n\n` +
					`[00:00:10](${link("10.16")}) Hi!`,
			);
		});

		test("a 400 about anything else is not sent again", async () => {
			providerMock.mockImplementation(async () =>
				Response.json(
					{
						error: {
							message:
								"Invalid file format. Supported formats: ['flac', 'm4a', 'mp3', 'mp4', 'mpeg', 'mpga', 'oga', 'ogg', 'wav', 'webm']",
							type: "invalid_request_error",
							param: "file",
							code: null,
						},
					},
					{ status: 400 },
				),
			);
			const plugin = useServer();

			await expect(finalNotice(plugin)).resolves.toBe(
				"Transcription failed: OpenAI-compatible server could not transcribe this audio.",
			);
			expect(providerMock).toHaveBeenCalledOnce();
		});

		test.each([
			["words", { text: verbose.text, words: verbose.words }, timedNote],
			[
				"segments and no words",
				{ text: verbose.text, segments: verbose.segments },
				`# Test Episode\n\n[00:00:01](${link("1")}) Hello there.\n\n` +
					`[00:00:10](${link("10")}) Hi!`,
			],
			["text alone", { text: "Hello there. Hi!" }, "# Test Episode\n\nHello there. Hi!"],
		])("an answer with %s is saved as its note", async (_answer, answer, note) => {
			providerMock.mockImplementation(async () => Response.json(answer));
			const plugin = useServer();

			await transcribe(plugin);

			expect(savedNote(plugin)).toBe(note);
		});

		test("with speaker labels on, saves the note without them and says so, as for any model without them", async () => {
			providerMock.mockImplementation(async () => Response.json(verbose));
			const plugin = useServer({ speakers: true });

			await expect(finalNotice(plugin)).resolves.toBe(
				"Saved without speaker labels, because OpenAI-compatible server does not label speakers. These providers do: ElevenLabs, Deepgram, OpenRouter.",
			);
			expect(sentText(providerMock.mock.calls[0][0])).not.toContain("diarize");
			expect(savedNote(plugin)).toBe(timedNote);
		});

		test.each([
			[
				"Transcribe current episode",
				(service: TranscriptionService) => service.transcribeCurrentEpisode(),
			],
			[
				"Transcribe current episode from audio",
				(service: TranscriptionService) => service.transcribeCurrentEpisodeFromAudio(),
			],
		])("%s asks for a model when none is entered, and sends nothing", async (_command, run) => {
			const plugin = useServer({ model: "  " });

			await run(new TranscriptionService(plugin));

			expect(noticeMessages).toEqual([
				"Enter a model for your OpenAI-compatible server in the transcript settings.",
			]);
			expect(getEpisodeAudioBufferMock).not.toHaveBeenCalled();
			expect(providerMock).not.toHaveBeenCalled();
		});

		test.each(["", "localhost:8000/v1", "ftp://files.example.com/v1"])(
			"asks for an http(s) address in place of %j, and sends nothing",
			async (serverUrl) => {
				const plugin = useServer({ serverUrl });

				new TranscriptionService(plugin).transcribeCurrentEpisodeFromAudio();

				expect(noticeMessages).toEqual([
					"Enter the address of your OpenAI-compatible server, starting with http:// or https:// and with no user name or password, in the transcript settings.",
				]);
				expect(providerMock).not.toHaveBeenCalled();
			},
		);

		test("a selected key that is not on this device stops the job instead of sending without it", async () => {
			const plugin = useServer({
				openAICompatibleSecretId: "podnotes-openai-compatible-api-key",
			});

			new TranscriptionService(plugin).transcribeCurrentEpisodeFromAudio();

			expect(noticeMessages).toEqual([
				"The selected OpenAI-compatible server API key is not available on this device. Select or create it in the transcript settings.",
			]);
			expect(providerMock).not.toHaveBeenCalled();
		});

		test.each([
			[
				"a rejected key",
				async () =>
					Response.json({ error: { message: "Invalid API Key" } }, { status: 401 }),
				"The server at localhost:8000 rejected the API key. Check it in the transcript settings.",
			],
			[
				"no such address or model",
				async () => new Response("Not Found", { status: 404 }),
				`The server at localhost:8000 has no ${MODEL} model at that address. Check the address and the model in the transcript settings.`,
			],
			[
				"no answer",
				() => Promise.reject(new TypeError("net::ERR_CONNECTION_REFUSED")),
				"PodNotes could not reach the server at localhost:8000. Check the address in the transcript settings.",
			],
		])("%s says what to check, in PodNotes' words", async (_failure, answer, sentence) => {
			providerMock.mockImplementation(answer);

			await expect(
				finalNotice(useServer({ openAICompatibleKey: "server-key" })),
			).resolves.toBe(`Transcription failed: ${sentence}`);
		});

		test.each([
			["a public feed's", publicFeed, () => publicFeed.url],
			[
				"a private feed's",
				{
					...publicFeed,
					url: privateFeedPlaceholder("Test Podcast"),
					urlSecretId: "podnotes-feed-url-1",
				},
				() => "https://private.example.com/feed/SUBSCRIBER-TOKEN.rss",
			],
		])(
			"%s episode is uploaded to a local server, and no request holds its address",
			async (_feed, feed, resolveUrl) => {
				providerMock.mockImplementation(async () => Response.json(verbose));
				const episode: Episode = {
					...mockEpisode,
					streamUrl: "https://cdn.example.com/SUBSCRIBER-TOKEN/episode.mp3",
					feedUrl: feed.url,
				};
				const plugin = useServer({
					feeds: savedFeedRepository(feed, [episode], resolveUrl),
				});

				await transcribe(plugin, episode);

				expect(providerMock).toHaveBeenCalledOnce();
				const [request] = providerMock.mock.calls[0];
				expect(request.url).toBe(ENDPOINT);
				expect((await fields(request)).find(([name]) => name === "file")).toEqual([
					"file",
					audio,
				]);
				for (const secret of [
					"SUBSCRIBER-TOKEN",
					"cdn.example.com",
					"private.example.com",
				]) {
					expect(sentText(request)).not.toContain(secret);
				}
			},
		);
	});
});

function sumOf(numbers: readonly number[]): number {
	return numbers.reduce((sum, number) => sum + number, 0);
}

function deepgramAnswer(words: Record<string, unknown>[]) {
	return { results: { channels: [{ alternatives: [{ words }] }] } };
}
