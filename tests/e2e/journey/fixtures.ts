import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { ObsidianClient } from "obsidian-e2e";
import { FIXTURE_HOST } from "../../../scripts/e2e-instance.mjs";
import { jsLiteral } from "../runtime";

export type FixtureTranscript = Readonly<{
	path: string;
	type: string;
	absolute?: boolean;
	/** Or made from the server's port, for a body that quotes the server's own addresses. */
	body?: string | ((port: number) => string);
}>;

export type FixtureEpisode = Readonly<{
	title: string;
	seconds: number | null;
	pubDate?: string;
	omitTitle?: boolean;
	description?: string;
	/** The item's `<content:encoded>`. */
	content?: string;
	guid?: string;
	transcripts?: readonly FixtureTranscript[];
	/** Serves the episode as an MP3 whose ID3 tag carries these chapters. */
	chapters?: readonly Readonly<{ title: string; startTime: number }>[];
}>;

export type FixtureFeed = Readonly<{
	/** Served fresh for a day. Otherwise `no-store`, so PodNotes asks again at each load. */
	cache?: boolean;
	title: string;
	slug: string;
	query?: string;
	/** The feed's own host and path, where the slug's would not do; media keeps the slug's. */
	host?: string;
	path?: string;
	artwork: boolean;
	episodes: readonly FixtureEpisode[];
}>;

export type FixtureServer = Readonly<{
	feedUrl(feed: FixtureFeed): string;
	mediaUrl(feed: FixtureFeed, episode: FixtureEpisode): string;
	artworkUrl(feed: FixtureFeed): string;
	audio(feed: FixtureFeed, episode: FixtureEpisode): Buffer;
	holdFeed(feed: FixtureFeed): () => Promise<void>;
	/** Answers the feed with a server error until the returned restore runs. */
	failFeed(feed: FixtureFeed): () => void;
	/**
	 * Drops every request without an answer, as a network that is gone does, until the
	 * returned function runs. `requests` still lists what was sent.
	 */
	disconnect(): () => void;
	/** Serves `episode` under `title` from now on, with its GUID and media unchanged. */
	retitle(feed: FixtureFeed, episode: FixtureEpisode, title: string): void;
	requests(): readonly string[];
	/** The address of the OpenAI-compatible transcription server this server also is. */
	transcriptionServerUrl: string;
	/** Each request the transcription server answered, oldest first. */
	transcriptions(): readonly ServerTranscription[];
	stop(): Promise<void>;
}>;

export type ServerTranscription = Readonly<{
	authorization: string | null;
	model: string | null;
	responseFormat: string | null;
	timestampGranularities: readonly string[];
	fileBytes: number;
	sha256: string | null;
}>;

const TRANSCRIPTIONS_PATH = "/v1/audio/transcriptions";
/** What the transcription server hears in any audio: one sentence at 0 s and one 12 s in. */
export const SERVER_SPEECH = ["Journey transcript opens here.", "A second speaker answers."];

export const SAMPLE_RATE = 8000;

export function pubDate(daysBefore: number): string {
	return new Date(Date.UTC(2026, 9, 10, 9) - daysBefore * 86_400_000).toUTCString();
}

export async function startFixtureServer(feeds: readonly FixtureFeed[]): Promise<FixtureServer> {
	const requests: string[] = [];
	const transcriptions: ServerTranscription[] = [];
	const routes = new Map<string, { type: string; body: Buffer; cache?: boolean }>();
	const holds = new Map<
		string,
		{ ready: Promise<void>; release: () => void; done: Promise<void>; complete: () => void }
	>();
	const failing = new Set<string>();
	let disconnected = false;
	const server = http.createServer((request, response) => {
		const path = request.url ?? "";
		requests.push(path);
		if (disconnected) {
			request.socket.destroy();
			return;
		}
		if (failing.has(path)) {
			response.writeHead(503).end();
			return;
		}
		if (request.method === "POST" && path === TRANSCRIPTIONS_PATH) {
			void answerTranscription(request, response, transcriptions);
			return;
		}
		const route = routes.get(path);
		if (!route) {
			response.writeHead(404).end();
			return;
		}
		const held = holds.get(path);
		const serve = () =>
			serveRange(request, response, route.type, route.body, route.cache === true);
		if (held) {
			response.once("finish", held.complete);
			response.once("close", held.complete);
			void held.ready.then(serve);
		} else serve();
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const { port } = server.address() as AddressInfo;
	const origin = `http://${FIXTURE_HOST}:${port}`;

	const feedPath = (feed: FixtureFeed) =>
		`${feed.path ?? `/${feed.slug}/feed.xml`}${feed.query ?? ""}`;
	const feedUrl = (feed: FixtureFeed) =>
		`http://${feed.host ?? FIXTURE_HOST}:${port}${feedPath(feed)}`;
	const artworkUrl = (feed: FixtureFeed) => `${origin}/${feed.slug}/artwork.svg`;
	const mediaPath = (feed: FixtureFeed, episode: FixtureEpisode) =>
		`/${feed.slug}/${feed.episodes.indexOf(episode) + 1}.${episode.chapters ? "mp3" : "wav"}`;
	const audio = (feed: FixtureFeed, episode: FixtureEpisode) => {
		const route = routes.get(mediaPath(feed, episode));
		if (!route) throw new Error(`${feed.title} / ${episode.title} has no audio.`);
		return route.body;
	};

	const serveFeed = (feed: FixtureFeed) =>
		routes.set(feedPath(feed), {
			type: "application/rss+xml",
			cache: feed.cache,
			body: Buffer.from(
				rss(
					feed,
					feed.artwork ? artworkUrl(feed) : null,
					(episode) =>
						episode.seconds === null
							? null
							: {
									url: `${origin}${mediaPath(feed, episode)}`,
									type: episode.chapters ? "audio/mpeg" : "audio/wav",
									bytes: audio(feed, episode).length,
								},
					(transcript) =>
						transcript.absolute
							? `${origin}/${feed.slug}/${transcript.path}`
							: transcript.path,
				),
			),
		});

	for (const feed of feeds) {
		feed.episodes.forEach((episode, index) => {
			if (episode.chapters && episode.seconds !== null) {
				const body = chapteredMp3(episode.seconds, episode.chapters);
				routes.set(mediaPath(feed, episode), { type: "audio/mpeg", body });
			} else if (episode.seconds !== null) {
				const body = wav(episode.seconds, 300 + 40 * index + 7 * feed.slug.length);
				routes.set(mediaPath(feed, episode), { type: "audio/wav", body });
			}
			for (const { path, type, body } of episode.transcripts ?? []) {
				if (body === undefined) continue;
				routes.set(`/${feed.slug}/${path}`, {
					type,
					body: Buffer.from(typeof body === "function" ? body(port) : body),
				});
			}
		});
		if (feed.artwork) {
			routes.set(`/${feed.slug}/artwork.svg`, {
				type: "image/svg+xml",
				body: Buffer.from(artworkSvg(feed.title)),
				cache: true,
			});
		}
		serveFeed(feed);
	}

	return {
		feedUrl,
		artworkUrl,
		mediaUrl: (feed, episode) => `${origin}${mediaPath(feed, episode)}`,
		audio,
		holdFeed: (feed) => {
			const path = feedPath(feed);
			let release!: () => void;
			let complete!: () => void;
			const ready = new Promise<void>((resolve) => {
				release = resolve;
			});
			const done = new Promise<void>((resolve) => {
				complete = resolve;
			});
			holds.set(path, { ready, release, done, complete });
			return async () => {
				holds.delete(path);
				release();
				await done;
			};
		},
		failFeed: (feed) => {
			const path = feedPath(feed);
			failing.add(path);
			return () => failing.delete(path);
		},
		disconnect: () => {
			disconnected = true;
			return () => {
				disconnected = false;
			};
		},
		retitle: (feed, episode, title) => {
			serveFeed({
				...feed,
				episodes: feed.episodes.map((each) =>
					each === episode ? { ...each, title } : each,
				),
			});
		},
		requests: () => [...requests],
		transcriptionServerUrl: `${origin}/v1`,
		transcriptions: () => [...transcriptions],
		stop: () =>
			new Promise<void>((resolve) => {
				for (const hold of holds.values()) hold.release();
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	};
}

/** Answers as a Whisper server does, with verbose_json words, or json text when asked for that. */
async function answerTranscription(
	request: http.IncomingMessage,
	response: http.ServerResponse,
	transcriptions: ServerTranscription[],
): Promise<void> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);
	const form = await new Request("http://127.0.0.1/", {
		method: "POST",
		headers: { "content-type": request.headers["content-type"] ?? "" },
		body: Buffer.concat(chunks),
	}).formData();
	const file = form.get("file");
	const bytes = file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : null;
	const field = (name: string) => {
		const value = form.get(name);
		return typeof value === "string" ? value : null;
	};
	transcriptions.push({
		authorization: request.headers.authorization ?? null,
		model: field("model"),
		responseFormat: field("response_format"),
		timestampGranularities: form
			.getAll("timestamp_granularities[]")
			.filter((value) => typeof value === "string"),
		fileBytes: bytes?.byteLength ?? 0,
		sha256: bytes && createHash("sha256").update(bytes).digest("hex"),
	});
	const words = SERVER_SPEECH.flatMap((sentence, index) =>
		sentence.split(" ").map((word, at) => ({
			word,
			start: index * 12 + at * 0.4,
			end: index * 12 + at * 0.4 + 0.3,
		})),
	);
	const text = SERVER_SPEECH.join(" ");
	response.writeHead(200, { "Content-Type": "application/json" });
	response.end(
		JSON.stringify(field("response_format") === "verbose_json" ? { text, words } : { text }),
	);
}

export function opmlDocument(entries: ReadonlyArray<{ title: string; url: string }>): string {
	const outlines = entries
		.map(
			({ title, url }) =>
				`\t\t<outline text="${escapeXml(title)}" type="rss" xmlUrl="${escapeXml(url)}"/>`,
		)
		.join("\n");
	return `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
	<head><title>Journey subscriptions</title></head>
	<body>
${outlines}
	</body>
</opml>
`;
}

export function wav(seconds: number, frequency = 440): Buffer {
	const samples = SAMPLE_RATE * seconds;
	const buffer = Buffer.alloc(44 + samples * 2);
	buffer.write("RIFF", 0);
	buffer.writeUInt32LE(36 + samples * 2, 4);
	buffer.write("WAVEfmt ", 8);
	buffer.writeUInt32LE(16, 16);
	buffer.writeUInt16LE(1, 20);
	buffer.writeUInt16LE(1, 22);
	buffer.writeUInt32LE(SAMPLE_RATE, 24);
	buffer.writeUInt32LE(SAMPLE_RATE * 2, 28);
	buffer.writeUInt16LE(2, 32);
	buffer.writeUInt16LE(16, 34);
	buffer.write("data", 36);
	buffer.writeUInt32LE(samples * 2, 40);
	for (let i = 0; i < samples; i++) {
		buffer.writeInt16LE(
			Math.round(3000 * Math.sin((2 * Math.PI * frequency * i) / SAMPLE_RATE)),
			44 + i * 2,
		);
	}
	return buffer;
}

/** Silent MPEG-1 Layer III frames, 36 ms each, behind an ID3v2.3 tag of CHAP frames. */
function chapteredMp3(seconds: number, chapters: NonNullable<FixtureEpisode["chapters"]>): Buffer {
	const frame = (id: string, body: Buffer) => {
		const header = Buffer.alloc(10);
		header.write(id, 0, "latin1");
		header.writeUInt32BE(body.length, 4);
		return Buffer.concat([header, body]);
	};
	const frames = chapters.map(({ title, startTime }, index) => {
		const times = Buffer.alloc(16, 0xff);
		times.writeUInt32BE(startTime * 1000, 0);
		times.writeUInt32BE((chapters[index + 1]?.startTime ?? seconds) * 1000, 4);
		const tit2 = frame("TIT2", Buffer.concat([Buffer.from([3]), Buffer.from(title, "utf8")]));
		return frame("CHAP", Buffer.concat([Buffer.from(`ch${index}\0`, "latin1"), times, tit2]));
	});
	const body = Buffer.concat(frames);
	const size = [21, 14, 7, 0].map((shift) => (body.length >> shift) & 0x7f);
	const tag = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, ...size]), body]);
	const audio = Buffer.alloc(Math.ceil(seconds / 0.036) * 144);
	for (let at = 0; at < audio.length; at += 144) audio.set([0xff, 0xfb, 0x18, 0xc0], at);
	return Buffer.concat([tag, audio]);
}

function serveRange(
	request: http.IncomingMessage,
	response: http.ServerResponse,
	type: string,
	body: Buffer,
	cache: boolean,
): void {
	const headers = {
		"Content-Type": type,
		"Accept-Ranges": "bytes",
		...(cache ? { "Cache-Control": "public, max-age=86400" } : { "Cache-Control": "no-store" }),
	};
	const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
	if (!range) {
		response.writeHead(200, { ...headers, "Content-Length": body.length });
		response.end(body);
		return;
	}
	const start = range[1] ? Number(range[1]) : body.length - Number(range[2]);
	const end =
		range[1] && range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
	response.writeHead(206, {
		...headers,
		"Content-Length": end - start + 1,
		"Content-Range": `bytes ${start}-${end}/${body.length}`,
	});
	response.end(body.subarray(start, end + 1));
}

function rss(
	feed: FixtureFeed,
	artworkUrl: string | null,
	enclosure: (episode: FixtureEpisode) => { url: string; type: string; bytes: number } | null,
	transcriptUrl: (transcript: FixtureTranscript) => string,
): string {
	const items = feed.episodes.map((episode) => {
		const media = enclosure(episode);
		return [
			"\t\t<item>",
			episode.omitTitle ? "" : `\t\t\t<title>${escapeXml(episode.title)}</title>`,
			episode.pubDate ? `\t\t\t<pubDate>${episode.pubDate}</pubDate>` : "",
			episode.guid ? `\t\t\t<guid isPermaLink="false">${escapeXml(episode.guid)}</guid>` : "",
			episode.description
				? `\t\t\t<description>${escapeXml(episode.description)}</description>`
				: "",
			episode.content
				? `\t\t\t<content:encoded>${escapeXml(episode.content)}</content:encoded>`
				: "",
			media
				? `\t\t\t<enclosure url="${escapeXml(media.url)}" type="${media.type}" length="${media.bytes}"/>`
				: "",
			...(episode.transcripts ?? []).map(
				(transcript) =>
					`\t\t\t<podcast:transcript url="${escapeXml(transcriptUrl(transcript))}" type="${escapeXml(transcript.type)}"/>`,
			),
			"\t\t</item>",
		]
			.filter(Boolean)
			.join("\n");
	});
	return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
	<channel>
		<title>${escapeXml(feed.title)}</title>
		<description>Journey fixture feed ${escapeXml(feed.title)}.</description>
${artworkUrl ? `\t\t<itunes:image href="${escapeXml(artworkUrl)}"/>\n` : ""}${items.join("\n")}
	</channel>
</rss>
`;
}

function artworkSvg(title: string): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
	<rect width="600" height="600" fill="#7c3aed"/>
	<text x="300" y="320" font-family="sans-serif" font-size="48" fill="#fff" text-anchor="middle">${escapeXml(title)}</text>
</svg>`;
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

export type ItunesResult = Readonly<{
	collectionName: string;
	feedUrl: string;
	artworkUrl100: string;
	collectionId: string;
}>;

/**
 * Obsidian's requestUrl goes to the main process over the `request-url` IPC
 * channel, so the stub sits there; every other request passes through untouched.
 */
export async function installItunesStub(
	obsidian: ObsidianClient,
	results: readonly ItunesResult[],
): Promise<void> {
	await obsidian.dev.evalJsonAsync(`(async () => {
		if (window.__podnotesJourneyItunes) throw new Error("The iTunes stub is already installed.");
		const ipc = window.electron.ipcRenderer;
		const originalSend = ipc.send;
		const results = ${jsLiteral(results)};
		const terms = [];
		const lookups = [];
		const answer = (replyChannel, found) => {
			const body = new TextEncoder().encode(JSON.stringify({ resultCount: found.length, results: found })).buffer;
			queueMicrotask(() => ipc.emit(replyChannel, {}, { status: 200, headers: { "content-type": "application/json" }, body }));
		};
		ipc.send = function (channel, replyChannel, request, ...rest) {
			const url = channel === "request-url" && typeof request?.url === "string" ? request.url : "";
			if (url.startsWith("https://itunes.apple.com/search?")) {
				terms.push(new URL(url).searchParams.get("term"));
				return answer(replyChannel, results);
			}
			if (url.startsWith("https://itunes.apple.com/lookup?")) {
				const id = new URL(url).searchParams.get("id");
				lookups.push(id);
				return answer(replyChannel, results.filter((result) => result.collectionId === id));
			}
			return originalSend.call(ipc, channel, replyChannel, request, ...rest);
		};
		window.__podnotesJourneyItunes = { ipc, originalSend, terms, lookups };
		return true;
	})()`);
}

export async function itunesSearchTerms(obsidian: ObsidianClient): Promise<string[]> {
	return await obsidian.dev.evalJson<string[]>("window.__podnotesJourneyItunes.terms");
}

export async function itunesLookupIds(obsidian: ObsidianClient): Promise<string[]> {
	return await obsidian.dev.evalJson<string[]>("window.__podnotesJourneyItunes.lookups");
}

export async function removeItunesStub(obsidian: ObsidianClient): Promise<void> {
	await obsidian.dev.evalJson(`(() => {
		const stub = window.__podnotesJourneyItunes;
		if (stub) stub.ipc.send = stub.originalSend;
		delete window.__podnotesJourneyItunes;
		return true;
	})()`);
}

const DEEPGRAM_ORIGIN = "https://api.deepgram.com/";

export async function installDeepgramTripwire(obsidian: ObsidianClient): Promise<void> {
	await obsidian.dev.evalJsonAsync(`(async () => {
		if (window.__podnotesJourneyDeepgram) throw new Error("The Deepgram tripwire is already installed.");
		const ipc = window.electron.ipcRenderer;
		const originalSend = ipc.send;
		const requests = [];
		ipc.send = function (channel, replyChannel, request, ...rest) {
			if (channel === "request-url" && typeof request?.url === "string" && request.url.startsWith(${jsLiteral(DEEPGRAM_ORIGIN)})) {
				requests.push(request.url);
				queueMicrotask(() => ipc.emit(replyChannel, {}, { status: 500, headers: {}, body: new ArrayBuffer(0) }));
				return;
			}
			return originalSend.call(ipc, channel, replyChannel, request, ...rest);
		};
		window.__podnotesJourneyDeepgram = { ipc, originalSend, requests };
		return true;
	})()`);
}

export async function deepgramRequests(obsidian: ObsidianClient): Promise<string[]> {
	return await obsidian.dev.evalJson<string[]>("window.__podnotesJourneyDeepgram.requests");
}

export async function removeDeepgramTripwire(obsidian: ObsidianClient): Promise<void> {
	await obsidian.dev.evalJson(`(() => {
		const tripwire = window.__podnotesJourneyDeepgram;
		if (tripwire) tripwire.ipc.send = tripwire.originalSend;
		delete window.__podnotesJourneyDeepgram;
		return true;
	})()`);
}

export type TranscriptionUpload = Readonly<{
	method: string;
	authorization: string | null;
	model: string | null;
	responseFormat: string | null;
	fileName: string | null;
	fileBytes: number;
	riffWave: boolean;
	sha256: string;
}>;

const OPENAI_TRANSCRIPTIONS_URL = "https://api.openai.com/v1/audio/transcriptions";

export async function installOpenAIStub(obsidian: ObsidianClient, text: string): Promise<void> {
	await obsidian.dev.evalJsonAsync(`(async () => {
		if (window.__podnotesJourneyOpenAI) throw new Error("The OpenAI stub is already installed.");
		const ipc = window.electron.ipcRenderer;
		const originalSend = ipc.send;
		const uploads = [];
		const answer = async (replyChannel, request) => {
			const form = await new Response(request.body, {
				headers: { "content-type": request.contentType ?? "" },
			}).formData();
			const file = form.get("file");
			const bytes = file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array();
			const ascii = (from, to) => String.fromCharCode(...bytes.slice(from, to));
			uploads.push({
				method: (request.method ?? "GET").toUpperCase(),
				authorization: new Headers(request.headers).get("authorization"),
				model: form.get("model"),
				responseFormat: form.get("response_format"),
				fileName: file instanceof File ? file.name : null,
				fileBytes: bytes.byteLength,
				riffWave: ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE",
				sha256: require("node:crypto").createHash("sha256").update(bytes).digest("hex"),
			});
			const body = new TextEncoder().encode(JSON.stringify({ text: ${jsLiteral(text)} })).buffer;
			ipc.emit(replyChannel, {}, { status: 200, headers: { "content-type": "application/json" }, body });
		};
		ipc.send = function (channel, replyChannel, request, ...rest) {
			if (channel === "request-url" && request?.url === ${jsLiteral(OPENAI_TRANSCRIPTIONS_URL)}) {
				void answer(replyChannel, request);
				return;
			}
			return originalSend.call(ipc, channel, replyChannel, request, ...rest);
		};
		window.__podnotesJourneyOpenAI = { ipc, originalSend, uploads };
		return true;
	})()`);
}

export async function transcriptionUploads(
	obsidian: ObsidianClient,
): Promise<TranscriptionUpload[]> {
	return await obsidian.dev.evalJson<TranscriptionUpload[]>(
		"window.__podnotesJourneyOpenAI.uploads",
	);
}

export async function removeOpenAIStub(obsidian: ObsidianClient): Promise<void> {
	await obsidian.dev.evalJson(`(() => {
		const stub = window.__podnotesJourneyOpenAI;
		if (stub) stub.ipc.send = stub.originalSend;
		delete window.__podnotesJourneyOpenAI;
		return true;
	})()`);
}

export type ElevenLabsRequest = Readonly<{
	method: string;
	apiKey: string | null;
	model: string | null;
	diarize: string | null;
	/** The address the request named in place of a file. */
	sourceUrl: string | null;
	fileBytes: number;
	sha256: string | null;
}>;

const ELEVENLABS_URL = "https://api.elevenlabs.io/v1/speech-to-text";

/** Answers ElevenLabs with `first` from one speaker at 0 s and `second` from another 12 s in. */
export async function installElevenLabsStub(
	obsidian: ObsidianClient,
	first: string,
	second: string,
): Promise<void> {
	await obsidian.dev.evalJsonAsync(`(async () => {
		if (window.__podnotesJourneyElevenLabs) throw new Error("The ElevenLabs stub is already installed.");
		const ipc = window.electron.ipcRenderer;
		const originalSend = ipc.send;
		const requests = [];
		const spoken = (sentence, speaker, from) => sentence.split(" ").flatMap((text, index) => {
			const start = from + index * 0.4;
			const word = { text, type: "word", start, end: start + 0.3, speaker_id: speaker };
			return index === 0 ? [word] : [{ text: " ", type: "spacing", start, end: start, speaker_id: speaker }, word];
		});
		const words = [...spoken(${jsLiteral(first)}, "speaker_0", 0), ...spoken(${jsLiteral(second)}, "speaker_1", 12)];
		const answer = async (replyChannel, request) => {
			const form = await new Response(request.body, {
				headers: { "content-type": request.contentType ?? "" },
			}).formData();
			const file = form.get("file");
			const bytes = file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : null;
			requests.push({
				method: (request.method ?? "GET").toUpperCase(),
				apiKey: new Headers(request.headers).get("xi-api-key"),
				model: form.get("model_id"),
				diarize: form.get("diarize"),
				sourceUrl: form.get("source_url"),
				fileBytes: bytes?.byteLength ?? 0,
				sha256: bytes && require("node:crypto").createHash("sha256").update(bytes).digest("hex"),
			});
			const body = new TextEncoder().encode(JSON.stringify({ language_code: "eng", text: ${jsLiteral(`${first} ${second}`)}, words })).buffer;
			ipc.emit(replyChannel, {}, { status: 200, headers: { "content-type": "application/json" }, body });
		};
		ipc.send = function (channel, replyChannel, request, ...rest) {
			if (channel === "request-url" && request?.url === ${jsLiteral(ELEVENLABS_URL)}) {
				void answer(replyChannel, request);
				return;
			}
			return originalSend.call(ipc, channel, replyChannel, request, ...rest);
		};
		window.__podnotesJourneyElevenLabs = { ipc, originalSend, requests };
		return true;
	})()`);
}

export async function elevenLabsRequests(obsidian: ObsidianClient): Promise<ElevenLabsRequest[]> {
	return await obsidian.dev.evalJson<ElevenLabsRequest[]>(
		"window.__podnotesJourneyElevenLabs.requests",
	);
}

export async function removeElevenLabsStub(obsidian: ObsidianClient): Promise<void> {
	await obsidian.dev.evalJson(`(() => {
		const stub = window.__podnotesJourneyElevenLabs;
		if (stub) stub.ipc.send = stub.originalSend;
		delete window.__podnotesJourneyElevenLabs;
		return true;
	})()`);
}

export type OpenRouterRequest = Readonly<{
	method: string;
	authorization: string | null;
	contentType: string | null;
	model: string | null;
	diarize: boolean;
	/** The `timestamp_granularities` the request asked for. */
	granularities: string[];
	/** The address the request named in place of the audio. */
	url: string | null;
	audioBytes: number;
	/** Of the audio the request carried, decoded from base64 for JSON. */
	sha256: string | null;
}>;

const OPENROUTER_TRANSCRIPTIONS_URL = "https://openrouter.ai/api/v1/audio/transcriptions";
const OPENROUTER_CATALOG_URL =
	"https://openrouter.ai/api/v1/models?output_modalities=transcription";

/**
 * Answers OpenRouter's transcriptions with `first` from one speaker at 0 s and `second` from
 * another 12 s in, and its catalog with the five models PodNotes offers. Qwen3 ASR answers
 * words without speakers, and Voxtral segments, or a 400 when asked for word times, as they do.
 */
export async function installOpenRouterStub(
	obsidian: ObsidianClient,
	first: string,
	second: string,
): Promise<void> {
	await obsidian.dev.evalJsonAsync(`(async () => {
		if (window.__podnotesJourneyOpenRouter) throw new Error("The OpenRouter stub is already installed.");
		const ipc = window.electron.ipcRenderer;
		const originalSend = ipc.send;
		const requests = [];
		const catalogReads = [];
		const spoken = (sentence, speaker, from) => sentence.split(" ").map((word, index) => {
			const start = from + index * 0.4;
			return { word, start, end: start + 0.3, speaker, speaker_label: "speaker_" + speaker, confidence: 0.99 };
		});
		const opening = spoken(${jsLiteral(first)}, 0, 0);
		const answering = spoken(${jsLiteral(second)}, 1, 12);
		const words = [...opening, ...answering];
		const text = ${jsLiteral(`${first} ${second}`)};
		const segments = [
			{ id: 0, start: 0, end: opening.at(-1).end, text: " " + ${jsLiteral(first)} },
			{ id: 1, start: 12, end: answering.at(-1).end, text: " " + ${jsLiteral(second)} },
		];
		const answers = {
			"mistralai/voxtral-mini-transcribe-3-0": (granularities) =>
				granularities.length > 0
					? [400, { error: { message: "Provider returned 400", code: 400 } }]
					: [200, { text, segments }],
			"qwen/qwen3-asr-1.7b": () => [200, { text, words: words.map(({ word, start, end }) => ({ word, start, end })) }],
		};
		const reply = (replyChannel, answer, status = 200) => {
			const body = new TextEncoder().encode(JSON.stringify(answer)).buffer;
			ipc.emit(replyChannel, {}, { status, headers: { "content-type": "application/json" }, body });
		};
		const answer = async (replyChannel, request) => {
			const headers = new Headers(request.headers);
			const contentType = request.contentType ?? null;
			let model = null;
			let diarize = false;
			let granularities = [];
			let url = null;
			let bytes = null;
			if (contentType === "application/json") {
				const body = JSON.parse(new TextDecoder().decode(request.body));
				model = body.model;
				diarize = body.diarize === true || body.provider?.options?.xai?.diarize === true;
				granularities = body.timestamp_granularities ?? [];
				url = body.input_audio?.url ?? null;
				if (body.input_audio?.data) bytes = Uint8Array.from(atob(body.input_audio.data), (char) => char.charCodeAt(0));
			} else {
				const form = await new Response(request.body, { headers: { "content-type": contentType ?? "" } }).formData();
				const file = form.get("file");
				model = form.get("model");
				diarize = form.get("diarize") === "true";
				granularities = form.getAll("timestamp_granularities[]");
				if (file instanceof Blob) bytes = new Uint8Array(await file.arrayBuffer());
			}
			requests.push({
				method: (request.method ?? "GET").toUpperCase(),
				authorization: headers.get("authorization"),
				contentType,
				model,
				diarize,
				granularities,
				url,
				audioBytes: bytes?.byteLength ?? 0,
				sha256: bytes && require("node:crypto").createHash("sha256").update(bytes).digest("hex"),
			});
			const [status, answer] = answers[model]?.(granularities) ?? [200, { text, words }];
			reply(replyChannel, answer, status);
		};
		ipc.send = function (channel, replyChannel, request, ...rest) {
			if (channel === "request-url" && request?.url === ${jsLiteral(OPENROUTER_TRANSCRIPTIONS_URL)}) {
				void answer(replyChannel, request);
				return;
			}
			if (channel === "request-url" && request?.url === ${jsLiteral(OPENROUTER_CATALOG_URL)}) {
				catalogReads.push(new Headers(request.headers).get("authorization"));
				queueMicrotask(() => reply(replyChannel, { data: ["x-ai/grok-stt-2.0", "elevenlabs/scribe-v3", "microsoft/mai-transcribe-2.5", "mistralai/voxtral-mini-transcribe-3-0", "qwen/qwen3-asr-1.7b"].map((id) => ({ id, expiration_date: null })) }));
				return;
			}
			return originalSend.call(ipc, channel, replyChannel, request, ...rest);
		};
		window.__podnotesJourneyOpenRouter = { ipc, originalSend, requests, catalogReads };
		return true;
	})()`);
}

export async function openRouterRequests(obsidian: ObsidianClient): Promise<OpenRouterRequest[]> {
	return await obsidian.dev.evalJson<OpenRouterRequest[]>(
		"window.__podnotesJourneyOpenRouter.requests",
	);
}

/** The Authorization header of each catalog read, null when there was none. */
export async function openRouterCatalogReads(obsidian: ObsidianClient): Promise<(string | null)[]> {
	return await obsidian.dev.evalJson<(string | null)[]>(
		"window.__podnotesJourneyOpenRouter.catalogReads",
	);
}

export async function removeOpenRouterStub(obsidian: ObsidianClient): Promise<void> {
	await obsidian.dev.evalJson(`(() => {
		const stub = window.__podnotesJourneyOpenRouter;
		if (stub) stub.ipc.send = stub.originalSend;
		delete window.__podnotesJourneyOpenRouter;
		return true;
	})()`);
}
