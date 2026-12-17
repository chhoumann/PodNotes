import type { Device } from "src/services/privateFeeds";
import type { TFile, Vault } from "obsidian";
import { get } from "svelte/store";
import type { FeedRepository } from "src/services/FeedRepository";
import {
	fetchPublishedTranscript,
	findPublishedTranscript,
} from "src/services/publishedTranscript";
import { parseTranscriptNote } from "src/services/publishedTranscript/note";
import type { TranscriptCue } from "src/services/publishedTranscript/parse";
import { groupCues } from "src/services/publishedTranscript/render";
import type { Episode } from "src/types/Episode";
import { TRANSCRIPT_PARAGRAPH_LIMITS } from "src/types/Transcript";
import { getEpisodeKey } from "src/utility/episodeKey";

export type Transcript =
	| { readonly kind: "timed"; readonly lines: readonly TranscriptCue[] }
	| { readonly kind: "untimed"; readonly lines: readonly { readonly text: string }[] };

/** The last line that starts at or before `time`, or -1 before the first. */
export function lineAt(lines: readonly { start: number }[], time: number): number {
	let at = -1;
	for (const [index, line] of lines.entries()) if (line.start <= time) at = index;
	return at;
}

/**
 * Lower case for Find that keeps the text's length, so a match's place in the folded text is
 * its place in the text: "İ" lowercases to two characters, so it folds to "i".
 */
export function foldCase(text: string): string {
	return text.replace(/\u0130/g, "i").toLowerCase();
}

/** A transcript and where it came from: the episode's feed, or its saved transcript note. */
export interface ShownTranscript {
	readonly source: "feed" | "note";
	readonly transcript: Transcript;
}

/** The episode's transcript note, which the panel reads when the feed has no transcript. */
export interface SavedNote {
	readonly vault: Pick<Vault, "cachedRead">;
	readonly file: TFile;
	readonly speakerTemplate: string;
}

let cached: { key: string; transcript: Transcript | null } | undefined;

/** Undefined when not cached; null when the episode's feed publishes no transcript. */
export function cachedTranscript(episode: Episode): Transcript | null | undefined {
	return cached?.key === getEpisodeKey(episode) ? cached.transcript : undefined;
}

/**
 * The transcript the episode's feed publishes, or else the one in its saved note, or null when
 * neither has one. Throws when the feed's could not be read and the note has none. Only the
 * feed's is cached: Obsidian caches the note, and the note changes when it is edited.
 */
export async function loadTranscript(
	feeds: FeedRepository,
	episode: Episode,
	signal: AbortSignal,
	device: Device,
	note?: SavedNote,
): Promise<ShownTranscript | null> {
	let feed: Transcript | null;
	try {
		const known = cachedTranscript(episode);
		feed =
			known === undefined ? await loadFeedTranscript(feeds, episode, signal, device) : known;
	} catch (error) {
		const saved = note && (await readNote(note));
		if (saved) return { source: "note", transcript: saved };
		throw error;
	}
	if (feed) return { source: "feed", transcript: feed };
	const saved = note && (await readNote(note));
	return saved ? { source: "note", transcript: saved } : null;
}

/** The transcript in the episode's saved note, or null when the note holds none. */
export async function readNote({
	vault,
	file,
	speakerTemplate,
}: SavedNote): Promise<Transcript | null> {
	const parsed = parseTranscriptNote(await vault.cachedRead(file), speakerTemplate);
	if (!parsed) return null;
	return parsed.kind === "timed"
		? { kind: "timed", lines: parsed.cues }
		: { kind: "untimed", lines: parsed.paragraphs.map((text) => ({ text })) };
}

/** The episode's published transcript as lines, or null when its feed publishes none. */
async function loadFeedTranscript(
	feeds: FeedRepository,
	episode: Episode,
	signal: AbortSignal,
	device: Device,
): Promise<Transcript | null> {
	const key = episode.podcastName;
	const source = await findPublishedTranscript(feeds, episode);
	const feedFailedBeforeTheEpisode =
		!source && !feeds.episodeMetadata(key, episode) && get(feeds).get(key)?.error;
	if (feedFailedBeforeTheEpisode) throw new Error("The feed did not load.");
	const parsed =
		source && (await fetchPublishedTranscript(feeds, episode, source, signal, device));
	const transcript: Transcript | null = !parsed
		? null
		: parsed.kind === "timed"
			? {
					kind: "timed",
					lines: groupCues(parsed.cues, TRANSCRIPT_PARAGRAPH_LIMITS.sentences),
				}
			: { kind: "untimed", lines: parsed.paragraphs.map((text) => ({ text })) };
	cached = { key: getEpisodeKey(episode), transcript };
	return transcript;
}
