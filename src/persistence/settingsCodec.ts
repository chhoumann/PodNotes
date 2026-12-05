import {
	DEFAULT_SETTINGS,
	FAVORITES_SETTINGS,
	LOCAL_FILES_SETTINGS,
	QUEUE_SETTINGS,
} from "src/constants";
import {
	migrateDownloadPath,
	migrateFeedNoteSettings,
	migrateNoteSettings,
	migrateSkipLength,
	migrateTranscriptSettings,
} from "src/settingsMigrations";
import { NEXT_TRACK_ACTIONS, PREVIOUS_TRACK_ACTIONS } from "src/types/Headset";
import type { IPodNotesSettings } from "src/types/IPodNotesSettings";
import { TRANSCRIPT_PARAGRAPH_LENGTHS } from "src/types/Transcript";
import {
	CREDENTIAL_KINDS,
	CREDENTIALS,
	isPodNotesSecretId,
	type CredentialReferenceSettings,
} from "src/types/Credentials";
import { sanitizeEpisodeListLimit } from "src/utility/episodeListLimit";
import { normalizePlaybackRate } from "src/utility/playbackRate";
import {
	decodeDownloadedEpisodes,
	decodePlayedEpisodes,
	decodePlaylists,
	decodePodNotes,
	decodeSavedFeeds,
} from "./collectionCodecs";
import {
	copySafeObject,
	isOption,
	optionalRecord,
	readBoolean,
	readClampedNumber,
	readFiniteNumber,
	readNullableString,
	readOption,
	readString,
	setOptionalString,
	type UnknownRecord,
	warn,
} from "./codecUtils";
import { decodeEpisode, decodePlaylist } from "./episodeCodec";
import type { PodNotesDataSchemaVersion } from "./podNotesData";

export function decodeSettings(
	root: UnknownRecord,
	warnings: Set<string>,
	sourceVersion: PodNotesDataSchemaVersion = 2,
): IPodNotesSettings {
	const defaultPlaybackRate = decodeNormalized(
		root,
		"defaultPlaybackRate",
		normalizePlaybackRate,
		warnings,
	);

	const defaultVolume = readClampedNumber(
		root,
		"defaultVolume",
		DEFAULT_SETTINGS.defaultVolume,
		0,
		1,
		warnings,
	);
	const episodeListLimit = decodeNormalized(
		root,
		"episodeListLimit",
		sanitizeEpisodeListLimit,
		warnings,
	);
	const secretIds = decodeSecretIds(root, warnings);

	return {
		savedFeeds: decodeSavedFeeds(root.savedFeeds, warnings),
		podNotes: decodePodNotes(root.podNotes, warnings),
		defaultPlaybackRate,
		defaultVolume,
		hidePlayedEpisodes: readBoolean(
			root,
			"hidePlayedEpisodes",
			DEFAULT_SETTINGS.hidePlayedEpisodes,
			warnings,
		),
		episodeListLimit,
		playedEpisodes: decodePlayedEpisodes(root.playedEpisodes, warnings),
		skipBackwardLength: decodeNormalized(
			root,
			"skipBackwardLength",
			(value) => migrateSkipLength(value, DEFAULT_SETTINGS.skipBackwardLength),
			warnings,
		),
		skipForwardLength: decodeNormalized(
			root,
			"skipForwardLength",
			(value) => migrateSkipLength(value, DEFAULT_SETTINGS.skipForwardLength),
			warnings,
		),
		headsetPreviousTrack: readOption(
			root,
			"headsetPreviousTrack",
			PREVIOUS_TRACK_ACTIONS,
			DEFAULT_SETTINGS.headsetPreviousTrack,
			warnings,
		),
		headsetNextTrack: readOption(
			root,
			"headsetNextTrack",
			NEXT_TRACK_ACTIONS,
			DEFAULT_SETTINGS.headsetNextTrack,
			warnings,
		),
		playlists: decodePlaylists(root.playlists, warnings),
		queue: decodePlaylist(root.queue, QUEUE_SETTINGS, warnings, "queue"),
		autoQueue: readBoolean(root, "autoQueue", DEFAULT_SETTINGS.autoQueue, warnings),
		favorites: decodePlaylist(root.favorites, FAVORITES_SETTINGS, warnings, "favorites"),
		localFiles: decodePlaylist(root.localFiles, LOCAL_FILES_SETTINGS, warnings, "localFiles"),
		currentEpisode:
			root.currentEpisode === undefined || root.currentEpisode === null
				? undefined
				: decodeEpisode(root.currentEpisode, warnings, "currentEpisode"),
		timestamp: decodeTimestamp(root.timestamp, warnings),
		note: decodeNote(root.note, warnings, sourceVersion),
		feedNote: decodeFeedNote(root.feedNote, warnings),
		download: decodeDownload(root.download, warnings),
		downloadedEpisodes: decodeDownloadedEpisodes(root.downloadedEpisodes, warnings),
		...secretIds,
		transcript: decodeTranscript(
			root.transcript,
			warnings,
			Boolean(secretIds.openAISecretId) || holdsPlaintextOpenAIKey(root, sourceVersion),
		),
	};
}

function decodeSecretIds(root: UnknownRecord, warnings: Set<string>): CredentialReferenceSettings {
	const ids = {} as CredentialReferenceSettings;
	for (const kind of CREDENTIAL_KINDS) {
		const key = CREDENTIALS[kind].settingsKey;
		const value = readString(root, key, DEFAULT_SETTINGS[key], warnings);
		const owned = !value || isPodNotesSecretId(kind, value);
		if (!owned) {
			warn(
				warnings,
				key,
				"foreign or wrong-provider SecretStorage ID; reference was removed",
			);
		}
		ids[key] = owned ? value : "";
	}
	return ids;
}

/**
 * The timestamp template before `{{linktime}}` became the default (#345).
 * PodNotes always writes the template, so data without one is older or
 * hand-edited and keeps the template it ran with.
 */
const LEGACY_TIMESTAMP_TEMPLATE = "- {{time}} ";

function decodeTimestamp(value: unknown, warnings: Set<string>): IPodNotesSettings["timestamp"] {
	const record = optionalRecord(value, warnings, "timestamp");
	const timestamp = {
		...copySafeObject(record),
		template: readString(record, "template", LEGACY_TIMESTAMP_TEMPLATE, warnings, "timestamp"),
		offset: readFiniteNumber(
			record,
			"offset",
			DEFAULT_SETTINGS.timestamp.offset,
			warnings,
			"timestamp",
		),
	};
	setOptionalString(timestamp, record, "quickAddChoiceId", warnings, "timestamp");
	return timestamp;
}

function decodeNote(
	value: unknown,
	warnings: Set<string>,
	sourceVersion: PodNotesDataSchemaVersion,
): IPodNotesSettings["note"] {
	const record = optionalRecord(value, warnings, "note");
	const path = readNullableString(record, "path", warnings, "note");
	const template = readNullableString(record, "template", warnings, "note");
	const validated =
		sourceVersion === 0
			? migrateNoteSettings({ path, template })
			: {
					path: typeof path === "string" ? path : DEFAULT_SETTINGS.note.path,
					template:
						typeof template === "string" ? template : DEFAULT_SETTINGS.note.template,
				};
	return { ...copySafeObject(record), ...validated };
}

function decodeFeedNote(value: unknown, warnings: Set<string>): IPodNotesSettings["feedNote"] {
	const record = optionalRecord(value, warnings, "feedNote");
	const migrated = migrateFeedNoteSettings({
		path: readNullableString(record, "path", warnings, "feedNote"),
		template: readNullableString(record, "template", warnings, "feedNote"),
	});
	return { ...copySafeObject(record), ...migrated };
}

function decodeDownload(value: unknown, warnings: Set<string>): IPodNotesSettings["download"] {
	const record = optionalRecord(value, warnings, "download");
	return {
		...copySafeObject(record),
		path: migrateDownloadPath(readNullableString(record, "path", warnings, "download")),
	};
}

/** Versions before 2.19.0 stored the OpenAI key itself, which startup moves into SecretStorage. */
function holdsPlaintextOpenAIKey(
	root: UnknownRecord,
	sourceVersion: PodNotesDataSchemaVersion,
): boolean {
	return (
		sourceVersion < 2 &&
		typeof root.openAIApiKey === "string" &&
		root.openAIApiKey.trim() !== ""
	);
}

function decodeTranscript(
	value: unknown,
	warnings: Set<string>,
	holdsOpenAIKey: boolean,
): IPodNotesSettings["transcript"] {
	const record = optionalRecord(value, warnings, "transcript");
	const diarization = optionalRecord(record.diarization, warnings, "transcript.diarization");
	const migrated = migrateTranscriptSettings({ ...record, diarization }, holdsOpenAIKey);

	for (const key of ["path", "template", "provider", "model", "serverUrl"]) {
		if (record[key] !== undefined && typeof record[key] !== "string") {
			warn(warnings, `transcript.${key}`, "expected a string");
		}
	}
	if (
		record.paragraphLength !== undefined &&
		!isOption(TRANSCRIPT_PARAGRAPH_LENGTHS, record.paragraphLength)
	) {
		warn(warnings, "transcript.paragraphLength", "unknown value");
	}
	if (diarization.enabled !== undefined && typeof diarization.enabled !== "boolean") {
		warn(warnings, "transcript.diarization.enabled", "expected a boolean");
	}
	if (
		diarization.speakerTemplate !== undefined &&
		typeof diarization.speakerTemplate !== "string"
	) {
		warn(warnings, "transcript.diarization.speakerTemplate", "expected a string");
	}

	return {
		...copySafeObject(record),
		...migrated,
		diarization: {
			...copySafeObject(diarization),
			...migrated.diarization,
		},
	};
}

/** The normalized number, with a warning when it differs from a stored value. */
function decodeNormalized(
	root: UnknownRecord,
	key: string,
	normalize: (value: unknown) => number,
	warnings: Set<string>,
): number {
	const value = root[key];
	const decoded = normalize(value);
	if (value !== undefined && value !== decoded) warn(warnings, key, "value was normalized");
	return decoded;
}
