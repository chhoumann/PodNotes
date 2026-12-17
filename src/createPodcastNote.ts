import { vaultFile } from "src/utility/vaultFile";
import { type App, Notice, TFile, TFolder } from "obsidian";
import {
	FilePathTemplateEngine,
	legacyReplaceIllegalFileNameCharactersInString,
	NoteTemplateEngine,
	type Rendered,
	templateHasTag,
} from "./TemplateEngine";
import type { Episode } from "./types/Episode";
import type { Chapter } from "./types/Chapter";
import type PodNotes from "./main";
import addExtension from "./utility/addExtension";
import { enforceMaxPathLength } from "./utility/enforceMaxPathLength";
import { createFileIfNotExists } from "./utility/createFileIfNotExists";
import { fetchChapters } from "./utility/fetchChapters";
import { findUniqueTitleMatch } from "./utility/episodeTitleMatch";
import { findByGuid } from "./utility/findByGuid";
import { addFrontmatterFields } from "./utility/noteFrontmatter";
import { type Device, vaultSafeLinkTarget } from "./services/privateFeeds";
import { openNote } from "./ui/openNote";
import { showTemplateWarnings } from "./ui/templateWarnings";

/**
 * Resolve the on-disk path of an episode's note from the configured template.
 * Centralized so the existence check, the open action, and creation all agree on
 * the exact same (length-capped) path, otherwise a truncated note would be
 * re-created on every invocation. See issue #22.
 */
/** What episode notes read: the vault, the note settings, and this device. */
export type NoteHost = Pick<PodNotes, "app" | "settings" | "device">;

export function getPodcastNotePath(host: NoteHost, episode: Episode): string {
	return renderPodcastNotePath(host.settings.note.path, episode, host.device()).text;
}

function renderPodcastNotePath(
	template: string,
	episode: Episode,
	device: Device,
	sanitizeFileName?: (value: string) => string,
): Rendered {
	const rendered = FilePathTemplateEngine(template, episode, device, sanitizeFileName);
	return { ...rendered, text: enforceMaxPathLength(addExtension(rendered.text, "md")) };
}

function getPodcastNotePathCandidates(
	template: string,
	episode: Episode,
	device: Device,
): string[] {
	return [
		...new Set([
			renderPodcastNotePath(template, episode, device).text,
			renderPodcastNotePath(
				template,
				episode,
				device,
				legacyReplaceIllegalFileNameCharactersInString,
			).text,
		]),
	];
}

function parentFolder(path: string): string {
	const separator = path.lastIndexOf("/");
	return separator === -1 ? "" : path.slice(0, separator);
}

function noteBasename(path: string): string {
	return (path.split("/").pop() ?? "").replace(/\.md$/i, "");
}

function getPodcastNoteTitleCandidates(episode: Episode, device: Device): string[] {
	return [
		...new Set([
			FilePathTemplateEngine("{{title}}", episode, device).text,
			FilePathTemplateEngine(
				"{{title}}",
				episode,
				device,
				legacyReplaceIllegalFileNameCharactersInString,
			).text,
		]),
	];
}

export default async function createPodcastNote(host: NoteHost, episode: Episode): Promise<void> {
	try {
		const { file, created } = await createPodcastNoteFileIfNotExists(host, episode);
		if (!created) new Notice(`Note for "${episode.title}" already exists`);

		void openNote(host.app, file);
	} catch (error) {
		console.error(error);
		new Notice(`Failed to create note: "${getPodcastNotePath(host, episode)}"`);
	}
}

export async function createPodcastNoteFileIfNotExists(
	host: NoteHost,
	episode: Episode,
): Promise<{ file: TFile; created: boolean }> {
	const existingFile = getPodcastNote(host, episode);
	if (existingFile) return { file: existingFile, created: false };

	const { settings } = host;
	const path = renderPodcastNotePath(settings.note.path, episode, host.device());
	const template = settings.note.template;
	const chapters = await getTemplateChapters(template, episode);
	// Sync can write the note while the chapters load.
	const arrivedFile = chapters && getPodcastNote(host, episode);
	if (arrivedFile) return { file: arrivedFile, created: false };

	const device = host.device();
	const content = NoteTemplateEngine(template, episode, { device, settings, chapters });
	const feedUrl = vaultSafeLinkTarget(episode, episode.feedUrl, device);
	const identified =
		episode.guid && feedUrl
			? addFrontmatterFields(content.text, [
					["guid", episode.guid],
					["feedUrl", feedUrl],
				])
			: content.text;

	const result = await createFileIfNotExists(host.app.vault, path.text, identified);
	if (result.created) showTemplateWarnings(path, content);
	return result;
}

async function getTemplateChapters(
	template: string,
	episode: Episode,
): Promise<Chapter[] | undefined> {
	if (!templateHasTag(template, "chapters")) return undefined;
	return (await fetchChapters(episode)) ?? [];
}

export function getPodcastNote(host: NoteHost, episode: Episode): TFile | null {
	return findExactPodcastNote(host, episode) ?? findPodcastNoteByTitleOverlap(host, episode);
}

/**
 * The note with the episode's guid, else the one at a path the template renders. It
 * skips the title-overlap scan of the notes folder.
 */
export function findExactPodcastNote(host: NoteHost, episode: Episode): TFile | null {
	return episodeNoteFinder(host)(episode);
}

/**
 * Finds the notes of a list's episodes: by guid, else at a path the note path template
 * renders. It reads the vault's note frontmatter once, so every row can ask. Make another
 * after a note is created, deleted or renamed.
 */
export function episodeNoteFinder(host: NoteHost): (episode: Episode) => TFile | null {
	const { app, settings } = host;
	const device = host.device();
	let byFeed: Map<unknown, IdentifiedNote[]> | undefined;
	return (episode) => {
		if (episode.guid && episode.feedUrl) {
			byFeed ??= notesByFeed(app);
			const note = findByGuid(byFeed.get(episode.feedUrl) ?? [], episode.guid);
			if (note) return note.file;
		}
		for (const path of getPodcastNotePathCandidates(settings.note.path, episode, device)) {
			const file = vaultFile(app.vault, path);
			if (file) return file;
		}
		return null;
	};
}

interface IdentifiedNote {
	file: TFile;
	guid: string;
}

/** The notes with a guid in their frontmatter, by the feedUrl they name. */
function notesByFeed({ vault, metadataCache }: App): Map<unknown, IdentifiedNote[]> {
	const byFeed = new Map<unknown, IdentifiedNote[]>();
	for (const file of vault.getMarkdownFiles()) {
		const frontmatter = metadataCache.getFileCache(file)?.frontmatter;
		if (typeof frontmatter?.guid !== "string") continue;
		const notes = byFeed.get(frontmatter.feedUrl);
		const note = { file, guid: frontmatter.guid };
		if (notes) notes.push(note);
		else byFeed.set(frontmatter.feedUrl, [note]);
	}
	return byFeed;
}

function findPodcastNoteByTitleOverlap(host: NoteHost, episode: Episode): TFile | null {
	const { vault } = host.app;
	const expectedPath = getPodcastNotePath(host, episode);
	const folderPath = parentFolder(expectedPath);
	const folder = folderPath ? vault.getAbstractFileByPath(folderPath) : vault.getRoot();
	if (!(folder instanceof TFolder)) return null;

	const siblings = folder.children.filter(
		(file): file is TFile => file instanceof TFile && file.extension === "md",
	);

	return (
		findUniqueTitleMatch(
			getPodcastNoteTitleCandidates(episode, host.device()),
			siblings,
			(file) => noteBasename(file.path),
		) ?? null
	);
}

export function openPodcastNote(host: NoteHost, episode: Episode): void {
	const file = getPodcastNote(host, episode);

	if (!file) {
		new Notice(`Note for "${episode.title}" does not exist`);
		return;
	}

	void openNote(host.app, file);
}
