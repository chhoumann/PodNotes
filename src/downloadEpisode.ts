import { isExternalFile, vaultFile } from "src/utility/vaultFile";
import { normalizePath, Notice, TFile } from "obsidian";
import { get } from "svelte/store";
import type PodNotes from "./main";
import type { Device } from "./services/privateFeeds";
import type DownloadedEpisode from "./types/DownloadedEpisode";
import {
	DownloadPathTemplateEngine,
	replaceIllegalFileNameCharactersInString,
} from "./TemplateEngine";
import type { Episode, EpisodeMediaType } from "./types/Episode";
import type { LocalEpisode } from "./types/LocalEpisode";
import { enforceMaxPathLength } from "./utility/enforceMaxPathLength";
import { ensureFolderExists } from "./utility/ensureFolderExists";
import { isLocalFile } from "./utility/isLocalFile";
import getUrlExtension from "./utility/getUrlExtension";
import getExtensionFromContentType from "./utility/getExtensionFromContentType";
import {
	getEpisodeMediaType,
	getEpisodeMediaTypeWithContainerHint,
	getMediaTypeFromContentType,
	getMediaTypeFromExtension,
	getMediaTypeFromPath,
	isAudioContainerExtension,
	isPlayableMediaExtension,
	isSameMediaSource,
} from "./utility/mediaType";
import {
	moveIntoPlace,
	partialPathFor,
	probeAndFetchFirstChunk,
	sweepStalePartials,
	writeStreamedFile,
} from "./download/streaming";
import { detectAudioFileExtension } from "./download/mediaSignatures";
import { confirmDestructive } from "./ui/confirmDestructive";
import { showTemplateWarnings } from "./ui/templateWarnings";
import { NetworkError, requestWithTimeout } from "./utility/networkRequest";

function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

interface DownloadedFile {
	/**
	 * The raw episode bytes, held exactly once. On memory-constrained mobile
	 * (Android) WebViews this single buffer is threaded straight to
	 * `vault.createBinary`; wrapping it in a Blob and round-tripping back to an
	 * ArrayBuffer used to triple the peak heap and OOM-crash the app (issue #113).
	 */
	data: ArrayBuffer;
	contentType: string;
}

function downloadRequestError(error: unknown): Error {
	return error instanceof NetworkError
		? new Error(`Failed to download episode: ${error.message}`)
		: new Error("Failed to download episode.");
}

// Transcription needs the entire audio buffer at once. Episode downloads use the
// bounded streaming path instead - see downloadEpisodeToDisk.
async function downloadFile(url: string): Promise<DownloadedFile> {
	let response;
	try {
		response = await requestWithTimeout(url, {
			method: "GET",
			acceptedStatuses: [200],
		});
	} catch (error: unknown) {
		throw downloadRequestError(error);
	}

	const contentType = response.headers["content-type"] ?? response.headers["Content-Type"] ?? "";

	return { data: response.arrayBuffer, contentType };
}

function parentFolderPath(filePath: string): string {
	return filePath.split("/").slice(0, -1).join("/");
}

/** What downloads read and write: the vault, the registry of local copies, and this device. */
export type DownloadHost = Pick<PodNotes, "app" | "library" | "device">;

// One destination family can have only one live download. The lock is acquired
// before any request or allocation and released only after the underlying work
// and cleanup settle. Different episodes never share another download's result.
const downloadsInFlight = new Map<string, AbortController>();
const removalsInFlight = new Set<string>();

/** Whether a download is running, for the command that cancels them. */
export function isDownloading(): boolean {
	return downloadsInFlight.size > 0;
}

/** Stops every running download and removes what it wrote. */
export function cancelDownloads(): void {
	for (const controller of downloadsInFlight.values()) controller.abort();
}

function normalizedDestinationFamily(
	downloadPathTemplate: string,
	episode: Episode,
	device: Device,
): string {
	return normalizePath(safeDownloadBasename(downloadPathTemplate, episode, device));
}

function downloadAlreadyInProgressError(): Error {
	return new Error("A download is already in progress for the selected destination.");
}

class DownloadCancelledError extends Error {}

function downloadDestinationCollisionError(filePath: string): Error {
	return new Error(`A file already exists at "${filePath}".`);
}

// Single source of truth for "what extension and on-disk path does this download
// get, and is it even playable". Shared by the streaming and legacy paths so the
// playability rule (#DL-07 / #213) and path resolution live in exactly one place.
// `headerBytes` only needs the first chunk — the signature sniff reads ~12 bytes.
function resolveDownloadTarget(
	episode: Episode,
	downloadPathTemplate: string,
	headerBytes: ArrayBuffer,
	contentType: string,
	device: Device,
): { extension: string; filePath: string } {
	const extension = inferFileExtensionFromDownload(episode, headerBytes, contentType) ?? "mp3";
	if (!downloadAppearsPlayable(contentType, extension, episode.mediaType)) {
		throw new Error("Not a playable media file");
	}
	return {
		extension,
		filePath: safeDownloadFilePath(downloadPathTemplate, episode, extension, device),
	};
}

function ownRegistrationAt(
	host: DownloadHost,
	episode: Episode,
	normalizedPath: string,
): DownloadedEpisode | undefined {
	const { downloadedEpisodes } = host.library;
	const registered = downloadedEpisodes.getEpisode(episode);
	if (!registered || normalizePath(registered.filePath) !== normalizedPath) return undefined;

	const anotherOwner = Object.values(get(downloadedEpisodes))
		.flat()
		.some(
			(candidate) =>
				candidate !== registered && normalizePath(candidate.filePath) === normalizedPath,
		);
	if (anotherOwner) return undefined;

	const owns = isLocalFile(episode)
		? Boolean(episode.filePath && normalizePath(episode.filePath) === normalizedPath)
		: isSameMediaSource(registered.streamUrl, episode.streamUrl);
	return owns ? registered : undefined;
}

function reuseOwnRegistration(
	host: DownloadHost,
	episode: Episode,
	filePath: string,
): "reused" | "free" | "foreign" {
	// A pending trash can still be indexed, but cannot satisfy a new download.
	const path = normalizePath(filePath);
	if (removalsInFlight.has(path)) throw new Error("File is being removed.");
	if (!vaultFile(host.app.vault, filePath)) return "free";
	const own = ownRegistrationAt(host, episode, path);
	if (!own) return "foreign";
	host.library.downloadedEpisodes.addEpisode(episode, filePath, own.size, {
		downloadedByPodNotes: own.downloadedByPodNotes,
	});
	return "reused";
}

// Download an episode to a vault file with bounded memory using the binary append
// API guaranteed by the plugin's minimum Obsidian version. Returns the on-disk path.
async function startDownloadEpisodeToDisk(
	host: DownloadHost,
	episode: Episode,
	downloadPathTemplate: string,
	signal: AbortSignal,
	onProgress?: (written: number, total: number | null) => void,
): Promise<string> {
	const device = host.device();
	const { adapter } = host.app.vault;
	// Fast path: if this episode is already on disk under the extension its URL
	// implies, skip the (potentially multi-MB) Range probe entirely. The probe is
	// only needed to discover the extension when the URL lacks one, or to confirm
	// the final path when the URL's extension is wrong — both still handled below.
	const urlExtension = getUrlExtension(episode.streamUrl);
	if (urlExtension) {
		const provisionalPath = safeDownloadFilePath(
			downloadPathTemplate,
			episode,
			urlExtension,
			device,
		);
		// A foreign occupant is not a collision yet - the sniffed final path may differ.
		if (reuseOwnRegistration(host, episode, provisionalPath) === "reused")
			return provisionalPath;
	}

	let probe;
	try {
		probe = await probeAndFetchFirstChunk(episode.streamUrl, undefined, signal);
	} catch (error) {
		throw downloadRequestError(error);
	}
	const { filePath } = resolveDownloadTarget(
		episode,
		downloadPathTemplate,
		probe.firstChunk,
		probe.contentType,
		device,
	);
	const reuse = reuseOwnRegistration(host, episode, filePath);
	if (reuse === "reused") return filePath;
	if (reuse === "foreign") throw downloadDestinationCollisionError(filePath);

	await ensureFolderExists(parentFolderPath(filePath), host.app.vault);

	// Stream to a sibling temp the vault watchers never see, then move the finished
	// file into place as one rename - so watcher plugins don't get a per-chunk
	// modify storm on the growing media file and re-scan it into an OOM crash.
	const tmpPath = partialPathFor(filePath);
	let moved = false;
	try {
		// When another destination is active, keep every partial. A later solo
		// download will sweep any orphan once no live writer could own it.
		await sweepStalePartials(
			adapter,
			parentFolderPath(filePath),
			() => downloadsInFlight.size > 1,
		);

		const total = await writeStreamedFile(
			adapter,
			episode.streamUrl,
			tmpPath,
			probe,
			onProgress,
			undefined,
			signal,
		);
		if (signal.aborted) throw new NetworkError("aborted");
		if (probe.totalSize !== null && total !== probe.totalSize) {
			throw new Error(`Incomplete download: got ${total} of ${probe.totalSize} bytes.`);
		}

		await moveIntoPlace(adapter, tmpPath, filePath);
		moved = true;

		host.library.downloadedEpisodes.addEpisode(episode, filePath, total, {
			downloadedByPodNotes: true,
		});
		return filePath;
	} finally {
		if (!moved) await removeDownloadFile(host, tmpPath, true);
	}
}

async function downloadEpisodeToDisk(
	host: DownloadHost,
	episode: Episode,
	downloadPathTemplate: string,
	onProgress?: (written: number, total: number | null) => void,
): Promise<string> {
	const destination = normalizedDestinationFamily(downloadPathTemplate, episode, host.device());
	if (downloadsInFlight.has(destination)) throw downloadAlreadyInProgressError();
	const controller = new AbortController();
	downloadsInFlight.set(destination, controller);
	try {
		return await startDownloadEpisodeToDisk(
			host,
			episode,
			downloadPathTemplate,
			controller.signal,
			onProgress,
		);
	} catch (error) {
		throw controller.signal.aborted ? new DownloadCancelledError() : error;
	} finally {
		downloadsInFlight.delete(destination);
	}
}

export default async function downloadEpisodeWithNotice(
	host: DownloadHost,
	episode: Episode,
	downloadPathTemplate: string,
): Promise<void> {
	showTemplateWarnings(DownloadPathTemplateEngine(downloadPathTemplate, episode, host.device()));
	const { doc, update } = createNoticeDoc(`Download "${episode.title}"`);
	const SOME_LARGE_INT_SO_THE_BOX_DOESNT_AUTO_CLOSE = 999999999;
	const notice = new Notice(doc, SOME_LARGE_INT_SO_THE_BOX_DOESNT_AUTO_CLOSE);

	const showSuccess = () =>
		update((bodyEl) =>
			bodyEl.createEl("p", {
				text: `Successfully downloaded "${episode.title}" from ${episode.podcastName}.`,
			}),
		);

	// This UX wrapper reports every failure as a Notice and always dismisses it
	// exactly once (#DL-03), then rethrows so the (fire-and-forget) caller can log
	// it. Callers that need the resulting path call downloadEpisodeToDisk directly.
	try {
		update((bodyEl) => bodyEl.createEl("p", { text: "Starting download..." }));

		const work = downloadEpisodeToDisk(
			host,
			episode,
			downloadPathTemplate,
			(written, total) => {
				const mb = (written / (1024 * 1024)).toFixed(1);
				const pct = total && total > 0 ? ` ${Math.round((written / total) * 100)}%` : "";
				update((bodyEl) =>
					bodyEl.createEl("p", { text: `Downloading...${pct} (${mb} MB)` }),
				);
			},
		);
		await work;

		showSuccess();
	} catch (error: unknown) {
		if (error instanceof DownloadCancelledError) {
			update((bodyEl) => bodyEl.createEl("p", { text: "Download cancelled." }));
			return;
		}
		update((bodyEl) => {
			bodyEl.createEl("p", {
				cls: "pn-download-error",
				text: `Download failed: ${getErrorMessage(error)}`,
			});
		});
		throw error;
	} finally {
		window.setTimeout(() => notice.hide(), 10000);
	}
}

function createNoticeDoc(title: string) {
	const doc = new DocumentFragment();
	doc.createDiv("pn-download-head").createSpan({ cls: "pn-download-title", text: title });
	const bodyEl = doc.createDiv("pn-download-body");

	return {
		doc,
		update: (updateFn: (bodyEl: HTMLDivElement) => void) => {
			bodyEl.empty();
			updateFn(bodyEl);
		},
	};
}

/**
 * Resolves the on-disk basename for a downloaded episode, guaranteeing a
 * per-episode file name even when the template is misconfigured.
 *
 * A template that resolves to an empty final segment — the legacy empty default
 * `""`, or any path ending in `/` — would otherwise produce a hidden `".<ext>"`
 * dotfile at the vault root that Obsidian never indexes, so the first download
 * silently writes junk and the second throws "File already exists" (#183). In
 * that case we fall back to the episode title (then a literal "episode" when the
 * title is empty or all-illegal). Leading/interior empty segments are dropped so
 * a stray slash can never yield an absolute-looking or double-slashed path.
 */
export function safeDownloadBasename(
	downloadPathTemplate: string,
	episode: Episode,
	device: Device,
): string {
	const segments = DownloadPathTemplateEngine(downloadPathTemplate, episode, device).text.split(
		"/",
	);
	const lastIndex = segments.length - 1;

	if (segments[lastIndex].trim() === "") {
		segments[lastIndex] = replaceIllegalFileNameCharactersInString(episode.title) || "episode";
	}

	return segments
		.filter((segment, index) => index === lastIndex || segment.trim() !== "")
		.join("/");
}

/**
 * The on-disk path for a downloaded episode, with a long title capped so it can't
 * trip ENAMETOOLONG (#22). Both the pre-download existence check and the write go
 * through this, so they always agree on the same (capped) path.
 */
export function safeDownloadFilePath(
	downloadPathTemplate: string,
	episode: Episode,
	extension: string,
	device: Device,
): string {
	const basename = safeDownloadBasename(downloadPathTemplate, episode, device);
	return enforceMaxPathLength(`${basename}.${extension}`, `.${extension}`);
}

export async function removeDownloadedEpisode(host: DownloadHost, episode: Episode): Promise<void> {
	const { downloadedEpisodes } = host.library;
	const registered = downloadedEpisodes.getEpisode(episode);
	if (!registered) return;
	if (!isLocalFile(registered)) {
		const { filePath, downloadedByPodNotes } = registered;
		if (!(await removeDownloadFile(host, filePath, downloadedByPodNotes))) return;
	}

	// Another download may have taken the same podcast and title while trashing.
	if (downloadedEpisodes.getEpisode(episode) === registered)
		downloadedEpisodes.removeEpisode(episode);
}

async function removeDownloadFile(
	{ app }: DownloadHost,
	filePath: string,
	owned = false,
): Promise<boolean> {
	if (!filePath) return true;
	const path = normalizePath(filePath);
	if (removalsInFlight.has(path)) return false;
	removalsInFlight.add(path);
	try {
		const file = app.vault.getAbstractFileByPath(filePath);
		if (isExternalFile(file)) return false;
		if (file instanceof TFile) {
			if (
				!owned &&
				!(await confirmDestructive(
					app,
					"Delete file?",
					`PodNotes cannot confirm that it downloaded "${file.path}".`,
					"Delete file",
					"Keep file",
				))
			)
				return true;
			// Older Obsidian versions resolve with undefined on success.
			return (await app.fileManager.trashFile(file)) !== false;
		}

		// Adapter writes can precede indexing. Never unlink a folder or an unconfirmed file.
		const { adapter } = app.vault;
		if (owned && !file && (await adapter.exists(filePath))) await adapter.remove(filePath);
		return true;
	} catch (error) {
		console.error(`Failed to remove downloaded file "${filePath}":`, error);
		return false;
	} finally {
		removalsInFlight.delete(path);
	}
}

function resolveLocalEpisodeFile(
	{ app, library }: DownloadHost,
	episode: LocalEpisode,
): TFile | null {
	for (const path of [
		episode.filePath,
		library.downloadedEpisodes.getEpisode(episode)?.filePath,
	]) {
		if (!path) continue;
		const file = vaultFile(app.vault, path);
		if (file) return file;
	}

	const link = episode.url?.trim();
	if (!link) return null;
	const innerLink = link.match(/^\[\[(.*)\]\]$/)?.[1] ?? link;
	const target = innerLink.split("|")[0].trim();
	if (!target) return null;

	const direct = vaultFile(app.vault, target);
	if (direct) return direct;
	const linked = app.metadataCache?.getFirstLinkpathDest(target, "");
	return linked ? vaultFile(app.vault, linked.path) : null;
}

function inferFileExtensionFromDownload(
	episode: Episode,
	data: ArrayBuffer,
	contentType: string,
): string | null {
	const contentTypeExtension = getExtensionFromContentType(contentType);
	if (getMediaTypeFromContentType(contentType) === "video" && contentTypeExtension) {
		return contentTypeExtension;
	}

	const urlExtension = getUrlExtension(episode.streamUrl);
	if (
		getMediaTypeFromExtension(urlExtension) === "video" &&
		!isAudioContainerExtension(urlExtension)
	) {
		return urlExtension;
	}

	const signatureExtension = detectAudioFileExtension(data);
	if (signatureExtension) {
		// A generic ISO-BMFF brand (mp42/isom/M4B...) resolves to "mp4"; for an
		// audio download keep it as m4a so a podcast served as audio/mp4 isn't
		// saved as *.mp4 and later treated as an ambiguous audio/video container
		// (Codex review #213). The hint comes from the content type or, failing
		// that, the episode's known media type.
		const isAudioDownload =
			getMediaTypeFromContentType(contentType) === "audio" || episode.mediaType === "audio";
		return (
			normalizeAudioExtension(signatureExtension, isAudioDownload ? "audio" : undefined) ??
			signatureExtension
		);
	}

	if (contentTypeExtension) {
		return contentTypeExtension;
	}

	if (urlExtension) {
		return urlExtension;
	}

	return null;
}

/**
 * Known non-media content types that can never be playable, even when the stream
 * URL ends in `.mp3`/`.mp4`: an expired private feed or a CDN that answers a 200
 * with an HTML/JSON error page (#DL-07). Only KNOWN textual/document types are
 * rejected here — `application/octet-stream` and other genuinely ambiguous binary
 * types are intentionally NOT listed, because servers legitimately serve real
 * media as octet-stream, so those still fall through to the extension/signature
 * heuristic.
 */
function isKnownNonMediaContentType(contentType: string): boolean {
	const normalizedType = contentType.split(";")[0].trim().toLowerCase();
	if (!normalizedType) return false;

	return (
		normalizedType.startsWith("text/") ||
		normalizedType === "application/json" ||
		normalizedType === "application/xml" ||
		// Structured XML/JSON families: rss+xml, atom+xml, xhtml+xml, problem+json,
		// ld+json, etc. An expired/private feed often answers a media URL with one
		// of these, and no real audio/video type uses a +xml/+json suffix (#DL-07 /
		// Codex review #213).
		normalizedType.endsWith("+xml") ||
		normalizedType.endsWith("+json")
	);
}

function downloadAppearsPlayable(
	contentType: string,
	extension: string | null,
	mediaTypeHint?: EpisodeMediaType,
): boolean {
	if (isKnownNonMediaContentType(contentType)) {
		return false;
	}

	const normalizedType = contentType.toLowerCase();
	const contentMediaType = getMediaTypeFromContentType(normalizedType);

	if (contentMediaType === "video") {
		return getMediaTypeFromExtension(extension) === "video";
	}

	if (normalizedType === "" && mediaTypeHint === "video") {
		return getMediaTypeFromExtension(extension) === "video";
	}

	return (
		normalizedType === "" || contentMediaType === "audio" || isPlayableMediaExtension(extension)
	);
}

function downloadAppearsAudio(
	contentType: string,
	extension: string | null,
	mediaTypeHint?: EpisodeMediaType,
): boolean {
	if (isKnownNonMediaContentType(contentType)) {
		return false;
	}

	const contentMediaType = getMediaTypeFromContentType(contentType);
	if (contentMediaType) {
		return contentMediaType === "audio" || isExplicitAudioContainer(extension, mediaTypeHint);
	}

	const normalizedType = contentType.toLowerCase();
	return (
		normalizedType === "" ||
		getMediaTypeFromExtension(extension) === "audio" ||
		isExplicitAudioContainer(extension, mediaTypeHint)
	);
}

function isExplicitAudioContainer(
	extension: string | null | undefined,
	mediaTypeHint?: EpisodeMediaType,
): boolean {
	return mediaTypeHint === "audio" && isAudioContainerExtension(extension);
}

function normalizeAudioExtension(
	extension: string | null,
	mediaTypeHint?: EpisodeMediaType,
): string | null {
	if (mediaTypeHint === "audio" && extension?.toLowerCase() === "mp4") {
		return "m4a";
	}

	return extension;
}

/**
 * Resolves the audio bytes for an episode for transcription.
 *
 * The returned bytes always belong to the given episode, regardless of the
 * user's download-path template. This is the fix for issue #107: transcription
 * previously went through the legacy download-to-disk path, which derived an
 * on-disk path from the download-path template and reused whatever file already
 * lived there, so
 * episodes that mapped to the same (non-unique) path — e.g. the default empty
 * path, or any path without `{{title}}` — were transcribed using a different
 * episode's audio.
 *
 * Resolution order:
 * 1. Local files already resolve to a unique, episode-specific path on disk.
 * 2. An already-downloaded copy is reused only when the downloaded-episodes
 *    registry (keyed by the episode, not a collidable path) confirms the file
 *    belongs to THIS episode — preserving the cache without the collision risk.
 * 3. Otherwise the episode's own stream URL is fetched into memory. Nothing is
 *    written to the vault, so the audio can never collide with another episode.
 */
export async function getEpisodeAudioBuffer(
	host: DownloadHost,
	episode: Episode,
): Promise<{ buffer: ArrayBuffer; extension: string }> {
	const { app } = host;
	const episodeMediaType = getEpisodeMediaType(episode);
	if (episodeMediaType !== "audio") {
		throw new Error("Transcription supports audio episodes only.");
	}
	const audioContainerHint = getAudioContainerHint(episode);

	if (isLocalFile(episode)) {
		const file = resolveLocalEpisodeFile(host, episode);
		if (!file) {
			throw new Error(
				`Unable to locate the local audio file for "${episode.title}". Try playing the file again.`,
			);
		}

		return readVaultAudio(app, file);
	}

	// Reuse a previously downloaded file only when the registry entry is the SAME
	// episode. The registry is keyed by podcastName+title, which two distinct
	// episodes can share (re-releases, placeholder titles), so also require the
	// stream source to match before trusting the cached bytes. Comparison is by
	// origin+path so a rotated signed-CDN query token (?token=...) still hits the
	// cache; a genuinely different episode has a different path and falls through
	// to a fresh fetch — correct, just not cached.
	const registered = host.library.downloadedEpisodes.getEpisode(episode);
	if (registered?.filePath && isSameMediaSource(registered.streamUrl, episode.streamUrl)) {
		const registeredMediaType = getEpisodeMediaTypeWithContainerHint(
			registered,
			audioContainerHint,
		);
		if (registeredMediaType !== "audio") {
			throw new Error("Transcription supports audio episodes only.");
		}

		const file = vaultFile(app.vault, registered.filePath);
		if (file) return readVaultAudio(app, file);
	}

	try {
		const { data, contentType } = await downloadFile(episode.streamUrl);
		const inferredExtension = inferFileExtensionFromDownload(episode, data, contentType);
		if (!downloadAppearsAudio(contentType, inferredExtension, audioContainerHint)) {
			throw new Error(
				`The downloaded file is not audio (received "${contentType}"). The episode may be unavailable or require re-authentication.`,
			);
		}

		return {
			buffer: data,
			extension: normalizeAudioExtension(inferredExtension, audioContainerHint) ?? "mp3",
		};
	} catch (error: unknown) {
		throw new Error(`Failed to fetch ${episode.title}: ${getErrorMessage(error)}`);
	}
}

function getAudioContainerHint(episode: Episode): EpisodeMediaType | undefined {
	if (episode.mediaType === "audio") return "audio";

	return isAudioContainerExtension(getUrlExtension(episode.streamUrl)) ? "audio" : undefined;
}

async function readVaultAudio(
	app: DownloadHost["app"],
	file: TFile,
): Promise<{ buffer: ArrayBuffer; extension: string }> {
	const fileExtension = file.extension || getUrlExtension(file.path) || "";
	const mediaType = isAudioContainerExtension(fileExtension)
		? "audio"
		: (getMediaTypeFromExtension(fileExtension) ?? getMediaTypeFromPath(file.path));
	if (mediaType !== "audio") {
		throw new Error(`Unable to read the non-audio file at "${file.path}".`);
	}

	const buffer = await app.vault.readBinary(file);
	return {
		buffer,
		extension: fileExtension.toLowerCase() === "mp4" ? "m4a" : fileExtension,
	};
}

// Binary signature detection lives in ./download/mediaSignatures
// (detectAudioFileExtension), imported above.
