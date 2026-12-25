import type { App } from "obsidian";
import { writable, type Readable, type Subscriber, type Unsubscriber } from "svelte/store";
import FeedDocumentParser, {
	type ParsedEpisodeDocument,
	type ParsedFeedDocument,
	type ParsedFeedEpisodes,
	type TranscriptLink,
} from "src/parser/feedDocumentParser";
import { DANGEROUS_KEYS, isPlainObject } from "src/persistence/codecUtils";
import { decodeDate, newestFirst } from "src/persistence/dateCodec";
import { DEFAULT_EPISODE_LIST_LIMIT } from "src/constants";
import type { Episode } from "src/types/Episode";
import type { PodcastFeed } from "src/types/PodcastFeed";
import { findByGuid } from "src/utility/findByGuid";
import { maxAgeMs, readHeader } from "src/utility/httpCache";
import { NetworkError, requestText } from "src/utility/networkRequest";

/** A savedFeeds key, the only identity of a subscription. */
export type FeedKey = string;

export type FeedStatus = "idle" | "loading" | "ready" | "stale" | "error";

/** "unavailable": the private feed URL is not on this device. "network": fetching or parsing failed. */
export type FeedError = "unavailable" | "network";

export interface FeedState {
	readonly feed: PodcastFeed;
	readonly status: FeedStatus;
	readonly error?: FeedError;
	/** Projected against `feed`. Keeps its array reference until the document, title or artwork changes. */
	readonly episodes: readonly Episode[];
	/** Set once the feed has a document, fresh or stale. */
	readonly channel?: ParsedFeedDocument;
}

/**
 * held: fetch only when there is no document.
 * cached: also fetch when its HTTP lifetime ended.
 * complete: also fetch when the cache had room for only part of the document.
 * network: always fetch.
 * restart: also give up on a request in flight, which can hang, and send another.
 */
export type LoadMode = "held" | "cached" | "complete" | "network" | "restart";

/** What a server gave to ask later whether a document changed. */
export interface FeedValidators {
	readonly etag?: string;
	readonly lastModified?: string;
}

/** An answer's caching headers. Without `maxAgeMs`, the next load asks the server again. */
interface FeedFreshness extends FeedValidators {
	readonly maxAgeMs?: number;
}

/** A fetched feed, or word that the document the validators came from is still current. */
export type FeedResponse = FeedFreshness & (ParsedFeedEpisodes | { readonly notModified: true });

export interface FeedRequest {
	/** Set when the repository holds the whole document they came from. */
	readonly validators?: FeedValidators;
	readonly signal: AbortSignal;
}

export type FeedCacheStorage = Pick<App, "loadLocalStorage" | "saveLocalStorage">;

/** Where a feed lives: its URL, or the placeholder and secret of a private feed. */
export type FeedAddress = Pick<PodcastFeed, "url" | "urlSecretId">;

export interface FeedRepositoryDeps {
	load(url: string, request: FeedRequest): Promise<FeedResponse>;
	/** The URL to fetch a feed from, or null when its private URL is not on this device. */
	resolveUrl(feed: FeedAddress): string | null;
	storage: FeedCacheStorage;
	now(): number;
}

interface FeedDocument extends FeedValidators {
	channel: ParsedFeedDocument;
	items: ParsedEpisodeDocument[];
	/** False when the cache kept only the newest items. */
	complete: boolean;
	updatedAt: number;
	/** When the server's lifetime for it ends. Missing in a cache an earlier version wrote. */
	freshUntil?: number;
}

interface Source {
	doc?: FeedDocument;
	error?: FeedError;
	/** Rejects when the fetch fails. */
	inflight?: Promise<void>;
	/** Gives up on the request in flight. */
	abort?: AbortController;
}

interface Projection {
	items?: ParsedEpisodeDocument[];
	title: string;
	artworkUrl: string;
	episodes: Episode[];
}

/**
 * Fetches, parses and caches feeds, and emits one state per subscription.
 *
 * Documents are keyed by feed URL, so subscriptions that share a URL share one
 * request and one document but get their own projected episodes. A source no
 * subscription references is dropped from `sources`, so a request still in flight
 * for it settles into a detached object nobody reads.
 */
export class FeedRepository implements Readable<ReadonlyMap<FeedKey, FeedState>> {
	private subscriptions = new Map<FeedKey, PodcastFeed>();
	/** The subscriptions' URLs: the documents worth caching. */
	private urls = new Set<string>();
	private readonly sources = new Map<string, Source>();
	private projections = new Map<FeedKey, Projection>();
	private readonly state = writable<ReadonlyMap<FeedKey, FeedState>>(new Map());
	private hydrated = false;
	/** A subscribed feed fetched a document the cache does not hold yet. */
	private unsaved = false;
	private disposed = false;
	private saveTimer: number | undefined;
	/** Newest episodes of each feed to cache. Falls when this device's storage is full. */
	private itemsKept = Infinity;

	constructor(private readonly deps: FeedRepositoryDeps) {
		// Earlier versions' caches can hold private feed URLs, so they go as soon as
		// PodNotes loads, not when a feed first loads (on mobile the view may stay closed).
		try {
			deps.storage.saveLocalStorage("podnotes:feed-cache:v5", null);
			for (const version of [1, 2, 3, 4]) {
				window.localStorage.removeItem(`podnotes:feed-cache:v${version}`);
			}
		} catch (error) {
			console.warn("PodNotes: could not remove old feed caches", error);
		}
	}

	subscribe(run: Subscriber<ReadonlyMap<FeedKey, FeedState>>): Unsubscriber {
		return this.state.subscribe(run);
	}

	setSubscriptions(feeds: Record<FeedKey, PodcastFeed>): void {
		const urls = new Set(Object.values(feeds).map((feed) => feed.url));
		const changed = [...urls].join() !== [...this.urls].join();
		this.subscriptions = new Map(Object.entries(feeds));
		this.urls = urls;
		for (const url of this.sources.keys()) {
			if (!urls.has(url)) this.sources.delete(url);
		}
		if (changed) this.persist();
		this.emit();
	}

	/**
	 * Resolves when every request it started or joined has settled, to false when one
	 * failed. Never rejects.
	 */
	load(keys: Iterable<FeedKey>, mode: LoadMode): Promise<boolean> {
		this.hydrate();
		const requests: Promise<void>[] = [];
		for (const key of keys) {
			const feed = this.subscriptions.get(key);
			const request = feed && this.request(feed, mode);
			if (request) requests.push(request);
		}
		return Promise.allSettled(requests).then((results) =>
			results.every(({ status }) => status === "fulfilled"),
		);
	}

	ensureAll({ online }: { online: boolean }): Promise<boolean> {
		this.hydrate();
		if (online) return this.load(this.subscriptions.keys(), "cached");
		for (const feed of this.subscriptions.values()) void this.request(feed, "cached", false);
		return Promise.resolve(true);
	}

	/**
	 * Episodes of the feed at `url`, named after its channel, for links that name a
	 * feed by URL. Fetches even a fresh feed, so a link finds an episode published
	 * since; the last copy stands in when the feed cannot be reached.
	 */
	async episodesAt(url: string): Promise<Episode[]> {
		const doc = await this.documentAt({ url }, "network");
		return projectEpisodes(doc.items, channelFeed(doc.channel, url));
	}

	/** Feed metadata that episodes do not carry, for one of a subscription's episodes. */
	episodeMetadata(key: FeedKey, episode: Episode): { transcripts: TranscriptLink[] } | undefined {
		const feed = this.subscriptions.get(key);
		const items = (feed && this.sources.get(feed.url)?.doc?.items) ?? [];
		// A guid is unique only within its feed, and another feed can share the subscription's name.
		const item =
			(feed?.url === episode.feedUrl ? findByGuid(items, episode.guid) : undefined) ??
			items.find(({ streamUrl }) => streamUrl === episode.streamUrl);
		return item && { transcripts: item.transcripts ?? [] };
	}

	itemUrl(key: FeedKey, reference: string): string | undefined {
		const [target] = reference.split("#", 1);
		if (/^[a-z][a-z\d+.-]*:/i.test(target)) return target;
		const feed = this.subscriptions.get(key);
		const base = feed && this.deps.resolveUrl(feed);
		if (!base) return undefined;
		try {
			return new URL(target, base).href;
		} catch {
			return undefined;
		}
	}

	/** The feed as a podcast, to preview, subscribe to or describe in a feed note. */
	async channelAt(feed: FeedAddress, mode: LoadMode = "cached"): Promise<PodcastFeed> {
		return channelFeed((await this.documentAt(feed, mode)).channel, feed.url);
	}

	private async documentAt(feed: FeedAddress, mode: LoadMode): Promise<FeedDocument> {
		this.hydrate();
		const source = this.source(feed.url);
		const failure = await this.request(feed, mode)?.then(
			() => undefined,
			(error: unknown) => error,
		);
		if (source.doc) return source.doc;
		throw failure instanceof Error ? failure : new Error("Could not load the feed");
	}

	/** Joins the feed's request in flight, or starts one when `mode` asks for it. */
	private request(feed: FeedAddress, mode: LoadMode, online = true): Promise<void> | undefined {
		const source = this.source(feed.url);
		if (source.inflight && mode !== "restart") return source.inflight;
		if (!this.needsFetch(source.doc, mode)) return undefined;
		const url = this.deps.resolveUrl(feed);
		if (url === null) {
			source.error = "unavailable";
			this.emit();
			return undefined;
		}
		return online ? this.fetch(feed.url, url) : undefined;
	}

	private source(url: string): Source {
		let source = this.sources.get(url);
		if (!source) this.sources.set(url, (source = {}));
		return source;
	}

	private needsFetch(doc: FeedDocument | undefined, mode: LoadMode): boolean {
		if (!doc || mode === "network" || mode === "restart") return true;
		if (mode === "held") return false;
		return (mode === "complete" && !doc.complete) || this.isExpired(doc);
	}

	private isExpired(doc: FeedDocument): boolean {
		return this.deps.now() >= (doc.freshUntil ?? doc.updatedAt);
	}

	/** `sourceUrl` keys the document; `url` is what to fetch, the secret one for a private feed. */
	private fetch(sourceUrl: string, url: string): Promise<void> {
		const source = this.source(sourceUrl);
		const superseded = source.abort;
		const controller = new AbortController();
		const current = () => source.abort === controller;
		// Only a whole document can stand for an unchanged feed.
		const known = source.doc?.complete ? source.doc : undefined;
		const validators =
			known?.etag || known?.lastModified
				? { etag: known.etag, lastModified: known.lastModified }
				: undefined;
		const request = this.deps
			.load(url, { validators, signal: controller.signal })
			.then(
				(response) => {
					// Whoever waited for a request that was given up on gets the newer one's outcome.
					if (!current()) return source.inflight;
					const now = this.deps.now();
					const freshness = {
						updatedAt: now,
						freshUntil: now + (response.maxAgeMs ?? 0),
						etag: response.etag,
						lastModified: response.lastModified,
					};
					if ("notModified" in response) {
						if (!known) throw new Error("The server sent no feed.");
						source.doc = {
							...known,
							...freshness,
							etag: response.etag ?? known.etag,
							lastModified: response.lastModified ?? known.lastModified,
						};
						source.error = undefined;
						if (this.urls.has(sourceUrl)) this.unsaved = true;
						return;
					}
					source.doc = {
						channel: response.feed,
						items: response.episodes,
						complete: true,
						...freshness,
					};
					source.error = undefined;
					if (this.urls.has(sourceUrl)) this.unsaved = true;
				},
				(error: unknown) => {
					if (!current()) return source.inflight;
					// A pasted or linked URL can carry a credential, so the log leaves it out.
					console.error("PodNotes: could not load a feed", error);
					source.error = "network";
					throw error;
				},
			)
			.finally(() => {
				if (!current()) return;
				source.inflight = undefined;
				source.abort = undefined;
				this.saveSoon();
				this.emit();
			});
		source.inflight = request;
		source.abort = controller;
		superseded?.abort();
		this.emit();
		return request;
	}

	/**
	 * The cache is one serialized value, so a refresh of every feed writes it once, when the
	 * last subscribed request settles, or when none has settled for a while, since a server
	 * that never answers must not keep the others out of the cache.
	 */
	private saveSoon(): void {
		if (!this.unsaved || this.disposed) return;
		this.stopSaveTimer();
		if (!this.loadingSubscribed()) this.persist();
		else this.saveTimer = window.setTimeout(() => this.persist(), SAVE_QUIET_MS);
	}

	private stopSaveTimer(): void {
		if (this.saveTimer !== undefined) window.clearTimeout(this.saveTimer);
		this.saveTimer = undefined;
	}

	private loadingSubscribed(): boolean {
		for (const url of this.urls) if (this.sources.get(url)?.inflight) return true;
		return false;
	}

	private statusOf(source: Source | undefined): FeedStatus {
		if (source?.inflight) return "loading";
		if (source?.doc) return source.error || this.isExpired(source.doc) ? "stale" : "ready";
		return source?.error ? "error" : "idle";
	}

	private emit(): void {
		const projections = new Map<FeedKey, Projection>();
		const state = new Map<FeedKey, FeedState>();
		for (const [key, feed] of this.subscriptions) {
			const source = this.sources.get(feed.url);
			const doc = source?.doc;
			let projection = this.projections.get(key);
			if (
				!projection ||
				projection.items !== doc?.items ||
				projection.title !== feed.title ||
				projection.artworkUrl !== feed.artworkUrl
			) {
				projection = {
					items: doc?.items,
					title: feed.title,
					artworkUrl: feed.artworkUrl,
					episodes: doc ? projectEpisodes(doc.items, feed) : [],
				};
			}
			projections.set(key, projection);
			state.set(key, {
				feed,
				status: this.statusOf(source),
				error: source?.error,
				episodes: projection.episodes,
				channel: doc?.channel,
			});
		}
		this.projections = projections;
		this.state.set(state);
	}

	private hydrate(): void {
		if (this.hydrated) return;
		this.hydrated = true;
		let cached: [string, FeedDocument][] = [];
		try {
			cached = decodeCache(this.deps.storage.loadLocalStorage(CACHE_KEY));
		} catch (error) {
			console.warn("PodNotes: could not read the feed cache", error);
		}
		const kept = cached.filter(([url]) => this.urls.has(url));
		for (const [url, doc] of kept) this.source(url).doc = doc;
		if (kept.length < cached.length) this.persist();
		if (kept.length) this.emit();
	}

	/**
	 * Writes the documents not cached yet and then stops writing, so a request that
	 * settles after the plugin unloads never replaces the cache a reloaded one wrote.
	 */
	dispose(): void {
		this.stopSaveTimer();
		if (this.unsaved) this.persist();
		this.disposed = true;
		for (const { abort } of this.sources.values()) abort?.abort();
	}

	/**
	 * Writes only subscribed feeds, so a removed one leaves the cache with the next write.
	 * Every episode is kept until the storage itself is full. Then each feed keeps its newest
	 * ones, and only after that do the feeds fetched longest ago go.
	 */
	private persist(): void {
		if (!this.hydrated || this.disposed) return;
		this.unsaved = false;
		let docs: [string, FeedDocument][] = [];
		for (const url of this.urls) {
			const doc = this.sources.get(url)?.doc;
			if (doc) docs.push([url, doc]);
		}
		docs.sort(([, a], [, b]) => b.updatedAt - a.updatedAt);
		try {
			// Clearing first leaves no cache, rather than an outdated one, when the write fails.
			this.deps.storage.saveLocalStorage(CACHE_KEY, null);
			for (;;) {
				const entries = docs.map(([url, doc]) => [url, newestItems(doc, this.itemsKept)]);
				try {
					this.deps.storage.saveLocalStorage(
						CACHE_KEY,
						JSON.stringify(Object.fromEntries(entries)),
					);
					return;
				} catch (error) {
					if (!isStorageFull(error) || docs.length === 0) throw error;
				}
				const longest = Math.min(
					this.itemsKept,
					Math.max(...docs.map(([, { items }]) => items.length)),
				);
				if (longest > DEFAULT_EPISODE_LIST_LIMIT) {
					this.itemsKept = Math.max(DEFAULT_EPISODE_LIST_LIMIT, Math.floor(longest / 2));
				} else {
					docs = docs.slice(0, Math.floor(docs.length / 2));
				}
			}
		} catch (error) {
			console.warn("PodNotes: could not save the feed cache", error);
		}
	}
}

function isStorageFull(error: unknown): boolean {
	return error instanceof DOMException && error.name === "QuotaExceededError";
}

const parser = new FeedDocumentParser();

export async function loadFeed(
	url: string,
	{ validators, signal }: Partial<FeedRequest> = {},
): Promise<FeedResponse> {
	const request = (headers: Record<string, string>, acceptedStatuses: number[]) =>
		requestText(url, {
			headers,
			maxResponseBytes: 16 * 1024 * 1024,
			acceptedStatuses,
			signal,
		});
	const conditions: Record<string, string> = {};
	if (validators?.etag) conditions["If-None-Match"] = validators.etag;
	if (validators?.lastModified) conditions["If-Modified-Since"] = validators.lastModified;

	let response;
	if (validators) {
		try {
			response = await request(conditions, [200, 304]);
		} catch (error) {
			// A server or platform that cannot handle a conditional request gets a plain one.
			const answered =
				error instanceof NetworkError &&
				(error.code === "unexpected-status" || error.code === "invalid-response");
			if (!answered) throw error;
		}
	}
	response ??= await request({}, [200]);
	const freshness: FeedFreshness = {
		maxAgeMs: maxAgeMs(response.headers, Date.now()),
		etag: readHeader(response.headers, "etag"),
		lastModified: readHeader(response.headers, "last-modified"),
	};
	if (response.status === 304) return { ...freshness, notModified: true };
	return { ...freshness, ...parser.parseEpisodes(response.text) };
}

function projectEpisodes(
	items: readonly ParsedEpisodeDocument[],
	feed: Pick<PodcastFeed, "title" | "url" | "artworkUrl">,
): Episode[] {
	const repeated = repeatedValues(items, "guid");
	const sharedTitles = repeatedValues(items, "title");
	return items.map((item) => ({
		title: item.title,
		streamUrl: item.streamUrl,
		url: item.itemLink || feed.url,
		description: item.description,
		content: item.content,
		podcastName: feed.title,
		artworkUrl: item.artworkUrl || feed.artworkUrl,
		episodeDate: item.episodeDate,
		feedUrl: feed.url,
		// A guid that several items repeat identifies none of them, so notes and links never get it.
		guid: item.guid && !repeated.has(item.guid) ? item.guid : undefined,
		sharedTitle: item.sharedTitle === true || sharedTitles.has(item.title) || undefined,
		itunesTitle: item.itunesTitle || "",
		episodeNumber: item.episodeNumber,
		duration: item.duration,
		chaptersUrl: item.chaptersUrl,
		mediaType: item.mediaType,
	}));
}

function channelFeed(channel: ParsedFeedDocument, url: string): PodcastFeed {
	return {
		title: channel.title,
		url,
		artworkUrl: channel.artworkUrl ?? "",
		link: channel.siteUrl,
		description: channel.description,
		author: channel.author,
	};
}

// v6 stores parsed documents instead of episodes projected for one subscription.
// v1-v4 lived in the global localStorage, v5 in the vault-scoped one.
const CACHE_KEY = "podnotes:feed-cache:v6";
/** How long no feed has settled before the ones that did are saved. */
const SAVE_QUIET_MS = 2000;

/** The newest items by date, in feed order, so an oldest-first feed still keeps its latest episodes. */
function newestItems(doc: FeedDocument, count: number): FeedDocument {
	if (doc.items.length <= count) return doc;
	const kept = new Set([...doc.items].sort(newestFirst).slice(0, count));
	// The cut can drop one of two items that share a guid or a title, which would make the other look unique.
	const repeated = repeatedValues(doc.items, "guid");
	const sharedTitles = repeatedValues(doc.items, "title");
	const items = doc.items
		.filter((item) => kept.has(item))
		.map((item) => ({
			...item,
			guid: item.guid && !repeated.has(item.guid) ? item.guid : undefined,
			// An earlier cut may have dropped the twin already.
			sharedTitle: item.sharedTitle === true || sharedTitles.has(item.title) || undefined,
		}));
	return { ...doc, items, complete: false };
}

/** Values of `field` that more than one item carries. */
function repeatedValues(
	items: readonly ParsedEpisodeDocument[],
	field: "guid" | "title",
): Set<string> {
	const seen = new Set<string>();
	const repeated = new Set<string>();
	for (const { [field]: value } of items)
		if (value) (seen.has(value) ? repeated : seen).add(value);
	return repeated;
}

function decodeCache(raw: unknown): [string, FeedDocument][] {
	let value: unknown;
	try {
		value = typeof raw === "string" ? JSON.parse(raw) : undefined;
	} catch {
		return [];
	}
	if (!isPlainObject(value)) return [];
	return Object.entries(value).flatMap(([url, entry]): [string, FeedDocument][] => {
		if (
			DANGEROUS_KEYS.has(url) ||
			!isPlainObject(entry) ||
			!isPlainObject(entry.channel) ||
			typeof entry.channel.title !== "string" ||
			!Number.isFinite(entry.updatedAt) ||
			!Array.isArray(entry.items)
		) {
			return [];
		}
		const items = entry.items.filter(
			(item): item is ParsedEpisodeDocument =>
				isPlainObject(item) &&
				typeof item.title === "string" &&
				typeof item.streamUrl === "string",
		);
		for (const item of items) {
			item.episodeDate = decodeDate(item.episodeDate);
			item.transcripts = decodeTranscripts(item.transcripts);
		}
		return [
			[
				url,
				{
					channel: entry.channel as unknown as ParsedFeedDocument,
					items,
					complete: entry.complete === true,
					updatedAt: entry.updatedAt as number,
					freshUntil: Number.isFinite(entry.freshUntil)
						? (entry.freshUntil as number)
						: undefined,
					etag: typeof entry.etag === "string" ? entry.etag : undefined,
					lastModified:
						typeof entry.lastModified === "string" ? entry.lastModified : undefined,
				},
			],
		];
	});
}

function decodeTranscripts(value: unknown): TranscriptLink[] | undefined {
	return Array.isArray(value) ? value.filter(isTranscriptLink) : undefined;
}

function isTranscriptLink(value: unknown): value is TranscriptLink {
	return (
		isPlainObject(value) &&
		typeof value.url === "string" &&
		(["type", "language", "rel"] as const).every(
			(name) => value[name] === undefined || typeof value[name] === "string",
		)
	);
}
