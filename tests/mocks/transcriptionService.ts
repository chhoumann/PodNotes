import { Blob, File } from "node:buffer";
import { TFile } from "obsidian";
import { readable } from "svelte/store";
import { afterEach, beforeEach, vi } from "vitest";
import type PodNotes from "src/main";
import type { TranscriptLink } from "src/parser/feedDocumentParser";
import type { FeedRepository } from "src/services/FeedRepository";
import type { CredentialKind } from "src/types/Credentials";
import type { Episode } from "src/types/Episode";
import type { TranscriptParagraphLength } from "src/types/Transcript";
import { corsBlockedFetch, providerMock, providerRequestUrl } from "./providerRequestUrl";

/** What each Notice opened with, oldest first. */
export const noticeMessages: string[] = [];

/** Stands in for the audio download. The providers answer through `providerMock`. */
export const getEpisodeAudioBufferMock = vi.fn();

/** Node's FormData, which jsdom hides behind its own. */
const { constructor: NodeFormData } = await new Response("", {
	headers: { "content-type": "application/x-www-form-urlencoded" },
}).formData();

/**
 * Resets the mock above, `providerMock`, `noticeMessages` and the catalogs read before each
 * test of the calling file, and blocks `fetch` as Obsidian's CORS check does for a provider. The file
 * still mocks `obsidian` and `../downloadEpisode` with these handles, because `vi.mock`
 * applies only to its own file.
 *
 * Files and forms are Node's, like the Request that encodes them. Given jsdom's, the Request
 * of Node 24 and later sends an upload without its bytes.
 */
export function installTranscriptionMocks(): void {
	beforeEach(async () => {
		vi.clearAllMocks();
		noticeMessages.length = 0;
		// Imported here: at the top it would load the engine before `vi.mock` gives it this module's mocks.
		(await import("src/services/transcription")).catalogs.set(new Map());
		providerMock.mockReset();
		vi.stubGlobal("fetch", corsBlockedFetch);
		vi.stubGlobal("Blob", Blob);
		vi.stubGlobal("File", File);
		vi.stubGlobal("FormData", NodeFormData);
		getEpisodeAudioBufferMock.mockResolvedValue({
			buffer: new ArrayBuffer(1024),
			extension: "mp3",
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});
}

/**
 * The `obsidian` module whose Notice records its opening message in `noticeMessages`
 * and whose requestUrl answers with `providerMock`.
 */
export function mockedObsidian(obsidian: typeof import("obsidian")): typeof import("obsidian") {
	class RecordingNotice extends obsidian.Notice {
		constructor(message: string | DocumentFragment, duration?: number) {
			super(message, duration);
			noticeMessages.push(String(message));
		}
	}
	return {
		...obsidian,
		Notice: RecordingNotice,
		requestUrl: providerRequestUrl as typeof obsidian.requestUrl,
	};
}

export const mockEpisode: Episode = {
	title: "Test Episode",
	streamUrl: "https://example.com/episode.mp3",
	url: "https://example.com/episode",
	description: "Test description",
	content: "Test content",
	podcastName: "Test Podcast",
	feedUrl: "https://example.com/feed.xml",
	artworkUrl: "https://example.com/artwork.jpg",
	episodeDate: new Date("2024-01-01"),
};

export function createMockPlugin(
	overrides: {
		openAIKey?: string;
		deepgramKey?: string;
		elevenLabsKey?: string;
		openRouterKey?: string;
		openAICompatibleKey?: string;
		/** The SecretStorage ID the settings name for the OpenAI-compatible server's key. */
		openAICompatibleSecretId?: string;
		/** The stored provider ID. OpenAI when left out. */
		provider?: string;
		/** The stored model ID. The recommended model when left out. */
		model?: string;
		/** The stored server address. */
		serverUrl?: string;
		/** How saved transcript notes group cues into paragraphs. */
		paragraphLength?: TranscriptParagraphLength;
		/** The settings ask for speaker labels. */
		speakers?: boolean;
		/** In place of a repository with no saved feed. */
		feeds?: FeedRepository;
		podcast?: Episode | null;
		existingTranscriptPath?: string | null;
		transcripts?: TranscriptLink[];
		feedUrl?: string;
		loadFeed?: () => Promise<boolean>;
	} = {},
): PodNotes {
	const {
		openAIKey = "test-api-key",
		deepgramKey = "",
		elevenLabsKey = "",
		openRouterKey = "",
		openAICompatibleKey = "",
		openAICompatibleSecretId = openAICompatibleKey ? "openai-compatible-secret" : "",
		provider = "openai",
		model = "",
		serverUrl = "",
		paragraphLength = "default",
		speakers = false,
		feeds,
		podcast = mockEpisode,
		existingTranscriptPath = null,
		transcripts,
		feedUrl = "https://example.com/feed.xml",
		loadFeed = async () => true,
	} = overrides;

	const existing = (path: string) =>
		path === existingTranscriptPath ? Object.assign(new TFile(), { path }) : null;
	const keys: Record<CredentialKind, string> = {
		openai: openAIKey,
		deepgram: deepgramKey,
		elevenlabs: elevenLabsKey,
		openrouter: openRouterKey,
		"openai-compatible": openAICompatibleKey,
	};
	const secretIds: Record<CredentialKind, string> = {
		openai: openAIKey ? "openai-secret" : "",
		deepgram: "",
		elevenlabs: "",
		openrouter: "",
		"openai-compatible": openAICompatibleSecretId,
	};

	return {
		settings: {
			openAISecretId: openAIKey ? "openai-secret" : "",
			deepgramSecretId: "",
			elevenLabsSecretId: "",
			openRouterSecretId: "",
			openAICompatibleSecretId,
			timestamp: { template: "- {{linktime}} ", offset: 5 },
			transcript: {
				path: "Transcripts/{{podcast}}/{{title}}.md",
				template: "# {{title}}\n\n{{transcript}}",
				provider,
				model,
				serverUrl,
				paragraphLength,
				diarization: { enabled: speakers, speakerTemplate: "" },
			},
			download: {
				path: "Downloads",
			},
		},
		feeds: feeds ?? {
			load: vi.fn(loadFeed),
			episodeMetadata: vi.fn(() => (transcripts ? { transcripts } : undefined)),
			itemUrl: vi.fn((_key: string, link: string) => new URL(link, feedUrl).href),
			subscribe: readable(new Map()).subscribe,
		},
		credentials: {
			get: vi.fn((_settings, kind: CredentialKind) => keys[kind] || null),
			has: vi.fn((_settings, kind: CredentialKind) => Boolean(keys[kind])),
			status: vi.fn((_settings, kind: CredentialKind) => {
				if (keys[kind]) return "available";
				return secretIds[kind] ? "missing" : "unconfigured";
			}),
		},
		api: {
			podcast,
		},
		device: () => ({ privateAddresses: new Map(), downloaded: () => undefined }),
		app: {
			vault: {
				getFileByPath: vi.fn(existing),
				getAbstractFileByPath: vi.fn(existing),
				readBinary: vi.fn(),
				create: vi.fn(),
				createFolder: vi.fn(),
			},
			workspace: {
				getActiveViewOfType: () => null,
				getLeaf: vi.fn(() => ({
					openFile: vi.fn(),
				})),
			},
		},
	} as unknown as PodNotes;
}
