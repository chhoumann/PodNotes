import { DEFAULT_SETTINGS } from "src/constants";
import type { Episode } from "src/types/Episode";
import { getEpisodeKey } from "src/utility/episodeKey";
import { ownRecord } from "src/utility/ownRecord";
import { isPlainObject, type UnknownRecord } from "./codecUtils";
import { toDocument } from "./podNotesData";

/**
 * Structural equality for JSON-like settings values. Key order does not matter;
 * array order does. Used to decide which side of a 3-way merge "changed".
 */
export function jsonValuesEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	// Import rollback compares live settings, where episode dates have been revived.
	if (a instanceof Date || b instanceof Date)
		return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
	if (a === null || b === null) return a === b;
	if (typeof a !== typeof b) return false;

	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b)) return false;
		if (a.length !== b.length) return false;
		return a.every((item, index) => jsonValuesEqual(item, b[index]));
	}

	if (typeof a === "object" && typeof b === "object") {
		const aRecord = a as UnknownRecord;
		const bRecord = b as UnknownRecord;
		const aKeys = Object.keys(aRecord);
		const bKeys = Object.keys(bRecord);
		if (aKeys.length !== bKeys.length) return false;
		return aKeys.every(
			(key) =>
				Object.prototype.hasOwnProperty.call(bRecord, key) &&
				jsonValuesEqual(aRecord[key], bRecord[key]),
		);
	}

	return false;
}

function ownValue(record: UnknownRecord, key: string): unknown {
	return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

type EpisodeEntry = UnknownRecord & { title: string };

/** An entry that has an episode key: its title, and its podcast name if any, are text. */
function isEpisodeEntry(value: unknown): value is EpisodeEntry {
	return (
		isPlainObject(value) &&
		typeof value.title === "string" &&
		(value.podcastName === undefined || typeof value.podcastName === "string")
	);
}

/** The identity playlists and downloads use, so same-titled episodes of two podcasts stay apart. */
function episodeEntryKey(entry: EpisodeEntry): string {
	return getEpisodeKey(entry as unknown as Episode);
}

const BUILT_IN_PLAYLISTS = new Set(["queue", "favorites", "localFiles"]);

/** Paths of a playlist's own field, so a user's playlist or podcast name never matches. */
function isPlaylistField(path: readonly string[], field: string): boolean {
	return (
		(path.length === 2 && BUILT_IN_PLAYLISTS.has(path[0]) && path[1] === field) ||
		(path.length === 3 && path[0] === "playlists" && path[2] === field)
	);
}

/** Playlist episode lists (queue, favorites, local files, custom playlists) and per-podcast downloads. */
function isEpisodeListPath(path: readonly string[]): boolean {
	return (
		isPlaylistField(path, "episodes") || (path.length === 2 && path[0] === "downloadedEpisodes")
	);
}

/** Maps whose entries are records: progress, saved feeds and note mappings. */
const ATOMIC_ENTRY_MAPS = new Set(["playedEpisodes", "savedFeeds", "podNotes"]);

/**
 * Values taken whole from local when both sides changed them. A per-field merge
 * of two different current episodes, of two progress records for one episode, of
 * two versions of one saved feed, or of two versions of one episode entry in a
 * list, yields a record no device wrote: one episode's title with another's
 * podcast, one device's position with the other's `finished`, one device's feed
 * URL with the other's private feed secret, or one source's stream URL with
 * another's file path.
 */
function isAtomicPath(path: readonly string[]): boolean {
	return (
		(path.length === 1 && path[0] === "currentEpisode") ||
		isPlaylistField(path, "currentEpisode") ||
		(path.length === 2 && ATOMIC_ENTRY_MAPS.has(path[0]))
	);
}

function indexByKey(items: EpisodeEntry[]): Map<string, EpisodeEntry> {
	const map = new Map<string, EpisodeEntry>();
	for (const item of items) {
		const key = episodeEntryKey(item);
		if (key && !map.has(key)) map.set(key, item);
	}
	return map;
}

/** Set when `disk` replaced a save that landed: what the file held when that save read it. */
interface Replaced {
	readonly read: unknown;
}

/** Whether `disk` holds nothing this device has not taken into account already. */
function isKnown(base: unknown, disk: unknown, replaced: Replaced | undefined): boolean {
	return jsonValuesEqual(disk, base) || (!!replaced && jsonValuesEqual(disk, replaced.read));
}

/**
 * A value whose fields only make sense together: an unchanged side yields. When both
 * changed, local wins, as an edit not saved yet, unless `disk` replaced its save.
 */
function mergeWhole<T>(base: T, local: T, disk: T, replaced?: Replaced): T {
	const takesDisk =
		!isKnown(base, disk, replaced) && (!!replaced || jsonValuesEqual(local, base));
	return structuredClone(takesDisk ? disk : local);
}

/**
 * Three-way merge of episode lists keyed by episode identity. Local order is
 * preserved; disk-only additions are appended. Local deletions win over
 * disk-only edits of the same key (same prefer-local conflict policy as leaf
 * merges). An entry both sides changed is taken whole, as mergeWhole does. An untitled
 * episode has no key: local ones stay in place and disk-only ones are dropped.
 */
function threeWayMergeEpisodeList(
	base: EpisodeEntry[],
	local: EpisodeEntry[],
	disk: EpisodeEntry[],
	replaced?: Replaced,
): unknown[] {
	const read = replaced?.read;
	const readMap = indexByKey(Array.isArray(read) ? read.filter(isEpisodeEntry) : []);
	const baseMap = indexByKey(base);
	const diskMap = indexByKey(disk);
	const result: unknown[] = [];
	const seen = new Set<string>();

	for (const item of local) {
		const key = episodeEntryKey(item);
		if (!key) {
			result.push(structuredClone(item));
			continue;
		}
		if (seen.has(key)) continue;
		seen.add(key);

		const baseItem = baseMap.get(key);
		const diskItem = diskMap.get(key);

		if (!diskItem) {
			// Keep local additions and local edits that conflict with disk deletion.
			if (!baseItem || !jsonValuesEqual(item, baseItem)) {
				result.push(structuredClone(item));
			}
			continue;
		}

		result.push(mergeWhole(baseItem, item, diskItem, replaced && { read: readMap.get(key) }));
	}

	for (const item of disk) {
		const key = episodeEntryKey(item);
		if (!key || seen.has(key)) continue;
		seen.add(key);

		// Local keys were already marked seen. Only disk-only additions survive;
		// keys present in base but absent locally were deliberately deleted.
		if (!baseMap.has(key)) result.push(structuredClone(item));
	}

	return result;
}

/**
 * Three-way merge for PodNotes data (and nested JSON-like values).
 *
 * - If local is unchanged from base, take disk (preserves other devices' edits).
 * - If disk is unchanged from base, take local (preserves in-memory edits).
 * - If both changed a `currentEpisode`, a progress record, a saved feed or a note
 *   mapping, take local whole.
 * - If both changed the same plain object, recurse per key.
 * - Episode lists merge by episode key.
 * - Other irreducible array/leaf conflicts prefer local.
 *
 * With `replaced`, `disk` came after local was saved, so a value both changed is taken
 * from disk instead. Lists still keep local's order and entries.
 */
export function threeWayMergeSettings<T>(
	base: T,
	local: T,
	disk: T,
	path: readonly string[] = [],
	replaced?: Replaced,
): T {
	if (jsonValuesEqual(local, disk)) return structuredClone(local);
	if (isKnown(base, disk, replaced)) return structuredClone(local);
	if (jsonValuesEqual(local, base)) return structuredClone(disk);
	if (isAtomicPath(path)) return mergeWhole(base, local, disk, replaced);

	if (
		(base === undefined || isPlainObject(base)) &&
		isPlainObject(local) &&
		isPlainObject(disk)
	) {
		const ancestor: UnknownRecord = base ?? {};
		const read = isPlainObject(replaced?.read) ? replaced.read : {};
		const keys = new Set([
			...Object.keys(ancestor),
			...Object.keys(local),
			...Object.keys(disk),
		]);
		const merged = ownRecord<unknown>();
		for (const key of keys) {
			const value = threeWayMergeSettings(
				ownValue(ancestor, key),
				ownValue(local, key),
				ownValue(disk, key),
				[...path, key],
				replaced && { read: ownValue(read, key) },
			);
			// JSON has no undefined: a merged-away key must be absent, or the
			// written document never equals the same document read back.
			if (value !== undefined) merged[key] = value;
		}
		return merged as T;
	}

	if (Array.isArray(local) && Array.isArray(disk) && isEpisodeListPath(path)) {
		const baseList: unknown[] = Array.isArray(base) ? base : [];
		if (
			local.every(isEpisodeEntry) &&
			disk.every(isEpisodeEntry) &&
			baseList.every(isEpisodeEntry)
		) {
			return threeWayMergeEpisodeList(baseList, local, disk, replaced) as T;
		}
	}

	// Other arrays and primitives: both sides diverged.
	return mergeWhole(base, local, disk, replaced);
}

function libraryOf(doc: unknown): string {
	return (doc as UnknownRecord).libraryId as string;
}

export function mergeDataFile<T>(base: T, local: T, disk: T): T {
	if (libraryOf(base) === libraryOf(disk)) return threeWayMergeSettings(base, local, disk);

	const emptyLibrary = toDocument(DEFAULT_SETTINGS) as T;
	const merged = threeWayMergeSettings(emptyLibrary, local, disk) as UnknownRecord;
	merged.libraryId = startedFirst(libraryOf(local), libraryOf(disk));
	return merged as T;
}

/**
 * `disk` replaced a save that had landed. The save merged memory, last in step with the file
 * at `base`, into the file it `read`, and `written` is the result. Only what neither of them
 * holds is new in `disk`, and it is newer than the save. A file of another library says
 * nothing about what this one held before.
 */
export function mergeReplacedSave<T>(base: T, read: T, written: T, disk: T): T {
	const [ancestor, latest = ancestor] = [base, read].filter(
		(known) => libraryOf(known) === libraryOf(disk),
	);
	return ancestor
		? threeWayMergeSettings(ancestor, written, disk, [], { read: latest })
		: mergeDataFile(base, written, disk);
}

function startedFirst(library: string, other: string): string {
	return library < other ? library : other;
}

/**
 * `disk` with the entries the codec dropped while reading `raw` put back from
 * `base`: map entries, and episode list entries by episode key. A dropped entry
 * is not a deletion on the other device; an entry `raw` lacks is. An entry that
 * is still there is taken from disk whole.
 */
export function restoreDropped<T>(base: T, disk: T, raw: unknown, path: readonly string[]): T {
	if (disk === undefined) return structuredClone(base);
	if (isAtomicPath(path)) return disk;

	if (isPlainObject(base) && isPlainObject(disk)) {
		// Not an object: the codec replaced the whole value, so every entry was dropped.
		const rawEntries = isPlainObject(raw) ? raw : {};
		const restored = ownRecord(disk);
		for (const [key, value] of Object.entries(base)) {
			if (Object.prototype.hasOwnProperty.call(disk, key)) {
				restored[key] = restoreDropped(value, disk[key], ownValue(rawEntries, key), [
					...path,
					key,
				]);
			} else if (!isPlainObject(raw) || Object.prototype.hasOwnProperty.call(raw, key)) {
				restored[key] = structuredClone(value);
			}
		}
		return restored as T;
	}

	if (
		Array.isArray(base) &&
		Array.isArray(disk) &&
		isEpisodeListPath(path) &&
		base.every(isEpisodeEntry) &&
		disk.every(isEpisodeEntry)
	) {
		const baseEntries: EpisodeEntry[] = base;
		const diskEntries: EpisodeEntry[] = disk;
		const kept = new Set(diskEntries.map(episodeEntryKey));
		const rawList: unknown[] = Array.isArray(raw) ? raw : [];
		const rawKeys = new Set(rawList.filter(isEpisodeEntry).map(episodeEntryKey));
		// An entry the codec dropped or repaired for its title or podcast name has no
		// key: any missing one may be it.
		const droppedUnkeyed = !Array.isArray(raw) || rawList.some((item) => !isEpisodeEntry(item));
		const dropped = baseEntries.filter((entry) => {
			const key = episodeEntryKey(entry);
			return !kept.has(key) && (rawKeys.has(key) || droppedUnkeyed);
		});
		return [...diskEntries, ...structuredClone(dropped)] as T;
	}

	return disk;
}
