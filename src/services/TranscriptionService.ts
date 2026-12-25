import type { Device } from "src/services/privateFeeds";
import { isExternalFile, vaultFile } from "src/utility/vaultFile";
import { Notice, TFile, type Vault } from "obsidian";
import type PodNotes from "../main";
import { FilePathTemplateEngine, type Rendered, TranscriptTemplateEngine } from "../TemplateEngine";
import { enforceMaxPathLength, lastSegmentExtension } from "../utility/enforceMaxPathLength";
import { ensureFolderExists } from "../utility/ensureFolderExists";
import { toError } from "../utility/toError";
import type { Episode } from "src/types/Episode";
import type { IPodNotesSettings } from "src/types/IPodNotesSettings";
import { openNote } from "src/ui/openNote";
import { showTemplateWarnings } from "src/ui/templateWarnings";
import { TimerNotice } from "src/ui/TimerNotice";
import {
	fetchPublishedTranscript,
	findPublishedTranscript,
	type ParsedTranscript,
	type PublishedTranscript,
	PublishedTranscriptError,
	renderTranscriptBody,
	timestampStyle,
} from "./publishedTranscript";
import {
	type ProviderChoice,
	refreshModels,
	transcribe,
	transcriptionChoice,
} from "./transcription";

export const TRANSCRIBE_FROM_AUDIO_COMMAND = "Transcribe current episode from audio";

type TranscriptSettings = Pick<IPodNotesSettings, "transcript">;

/**
 * Where an episode's transcript note goes, capped so a long title can't trip ENAMETOOLONG.
 * The extension comes from the transcript path, so a custom one is kept.
 */
function transcriptPath(settings: TranscriptSettings, episode: Episode, device: Device): Rendered {
	const rendered = FilePathTemplateEngine(settings.transcript.path, episode, device);
	return {
		...rendered,
		text: enforceMaxPathLength(rendered.text, lastSegmentExtension(rendered.text)),
	};
}

/** The episode's transcript note, if one is at the transcript path. */
export function transcriptNote(
	vault: Vault,
	settings: TranscriptSettings,
	episode: Episode,
	device: Device,
): TFile | null {
	return vaultFile(vault, transcriptPath(settings, episode, device).text);
}

/** What the user reads when the settings name a provider this version does not have. */
function unknownProvider(storedId: string): string {
	return `This version of PodNotes cannot transcribe with ${storedId}. Update PodNotes, or choose another provider in the transcript settings.`;
}

function queueKey(episode: Episode): string {
	return `${episode.podcastName}:${episode.title}`;
}

interface TranscriptionJob {
	readonly episode: Episode;
	readonly source:
		| { readonly kind: "published"; readonly transcript: PublishedTranscript }
		| { readonly kind: "audio" };
}

interface Outcome {
	/** Fills the template's `{{transcript}}` tag. */
	readonly body: string;
	/** What the notice says once the note is saved. */
	readonly completion: string;
	/** The note is not all that was asked for, and `completion` says why. */
	readonly warns: boolean;
}

export class TranscriptionService {
	private plugin: PodNotes;
	private disposed = false;
	/** Ends every transcription under way. Replaced once used, so later ones can run. */
	private work = new AbortController();
	private readonly activeNotices = new Set<ReturnType<typeof TimerNotice>>();
	/** Feed lookups for a published transcript, before their transcription starts. */
	private lookups = 0;
	private readonly activeTranscriptions = new Set<string>();

	constructor(plugin: PodNotes) {
		this.plugin = plugin;
	}

	/** `paid: false` stops at a Notice when no published transcript is found, instead of sending the audio to the user's provider. */
	async transcribeCurrentEpisode({ paid = true } = {}): Promise<void> {
		if (this.disposed) return;
		const episode = this.plugin.api.podcast;
		if (!episode) {
			new Notice("No episode is currently playing.");
			return;
		}

		const { signal } = this.work;
		let transcript: PublishedTranscript | undefined;
		this.lookups++;
		try {
			transcript = await unlessAborted(
				findPublishedTranscript(this.plugin.feeds, episode),
				signal,
			);
		} catch (error) {
			if (signal.aborted) return;
			throw error;
		} finally {
			this.lookups--;
		}

		if (transcript) {
			this.start({ episode, source: { kind: "published", transcript } });
		} else if (!paid) {
			new Notice("No published transcript was found for this episode.");
		} else {
			const refusal = this.refusal();
			if (refusal) new Notice(refusal);
			else this.start({ episode, source: { kind: "audio" } });
		}
	}

	transcribeCurrentEpisodeFromAudio(): void {
		if (this.disposed) return;
		const refusal = this.refusal();
		if (refusal) {
			new Notice(refusal);
			return;
		}
		const episode = this.plugin.api.podcast;
		if (!episode) {
			new Notice("No episode is currently playing.");
			return;
		}
		this.start({ episode, source: { kind: "audio" } });
	}

	/** Why audio cannot go to the chosen provider from this device, or undefined when it can. */
	private refusal(): string | undefined {
		const run = this.runnable();
		return typeof run === "string" ? run : undefined;
	}

	/** The provider and key audio goes to from this device, or the sentence that says why it cannot. */
	private runnable(): { choice: ProviderChoice; apiKey: string } | string {
		const { settings, credentials } = this.plugin;
		const choice = transcriptionChoice(settings);
		if (choice.provider === undefined) return unknownProvider(choice.label);
		const { provider, label, server } = choice;
		if (server && !server.endpoint) {
			return `Enter the address of your ${label}, starting with http:// or https:// and with no user name or password, in the transcript settings.`;
		}
		if (server && !choice.model.id) {
			return `Enter a model for your ${label} in the transcript settings.`;
		}
		const apiKey = credentials.get(settings, provider);
		const status = credentials.status(settings, provider);
		if (apiKey || (server && status === "unconfigured")) {
			return { choice, apiKey: apiKey ?? "" };
		}
		return status === "missing"
			? `The selected ${label} API key is not available on this device. Select or create it in the transcript settings.`
			: `Select or create ${/^[AEIOU]/.test(label) ? "an" : "a"} ${label} API key in the transcript settings on this device.`;
	}

	private start(job: TranscriptionJob): void {
		const existing = transcriptNote(
			this.plugin.app.vault,
			this.plugin.settings,
			job.episode,
			this.plugin.device(),
		);
		if (existing) {
			new Notice(`You've already transcribed this episode - found ${existing.path}.`);
			return;
		}

		const episodeKey = queueKey(job.episode);
		if (this.activeTranscriptions.has(episodeKey)) {
			new Notice("This episode is already transcribing.");
			return;
		}

		// Each runs at once. A provider that wants fewer answers 429, which the sender waits out.
		this.activeTranscriptions.add(episodeKey);
		void this.transcribeEpisode(job).finally(() => {
			this.activeTranscriptions.delete(episodeKey);
		});
	}

	/** Whether a transcription is under way, for the command that cancels them. */
	get busy(): boolean {
		return this.lookups > 0 || this.activeTranscriptions.size > 0;
	}

	/** Stops waiting for every transcription under way and saves no note for them. */
	cancelAll(): void {
		const { work } = this;
		this.work = new AbortController();
		work.abort(new DOMException("The transcription was cancelled.", "AbortError"));
	}

	private async transcribeEpisode({ episode, source }: TranscriptionJob): Promise<void> {
		const { signal } = this.work;
		signal.throwIfAborted();
		const notice = TimerNotice(`Transcription: ${episode.title}`, "Preparing to transcribe...");
		this.activeNotices.add(notice);
		const updateNotice = (message: string) => {
			if (!this.disposed) notice.update(message);
		};
		// Work that a cancel cannot stop may still report.
		const onProgress = (message: string) => {
			if (!signal.aborted) updateNotice(message);
		};
		// A failure, or a note saved with a warning, asks for an action, so it stays until clicked.
		let lasting = true;

		try {
			const existing = transcriptNote(
				this.plugin.app.vault,
				this.plugin.settings,
				episode,
				this.plugin.device(),
			);
			if (existing) {
				notice.stop();
				lasting = false;
				updateNotice(`Transcript already exists - skipped (${existing.path}).`);
				return;
			}

			const outcome =
				source.kind === "published"
					? await this.readPublishedTranscript(
							episode,
							source.transcript,
							onProgress,
							signal,
						)
					: await this.transcribeAudio(episode, onProgress, signal);
			signal.throwIfAborted();

			updateNotice("Saving transcription...");
			await this.saveTranscription(episode, outcome.body, signal);
			if (this.disposed) return;

			notice.stop();
			lasting = outcome.warns;
			updateNotice(outcome.completion);
		} catch (error) {
			if (this.disposed) return;
			notice.stop();
			if (signal.aborted) {
				lasting = false;
				updateNotice("Transcription cancelled.");
				return;
			}
			console.error("Transcription error:", error);
			updateNotice(
				error instanceof PublishedTranscriptError
					? this.publishedTranscriptFailure(error)
					: `Transcription failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		} finally {
			notice.stop();
			if (this.disposed) {
				notice.dispose();
				this.activeNotices.delete(notice);
			} else if (!lasting) {
				notice.scheduleHide(5000, () => this.activeNotices.delete(notice));
			}
		}
	}

	private async readPublishedTranscript(
		episode: Episode,
		transcript: PublishedTranscript,
		updateNotice: (message: string) => void,
		signal: AbortSignal,
	): Promise<Outcome> {
		updateNotice("Fetching the published transcript...");
		const parsed = await unlessAborted(
			fetchPublishedTranscript(
				this.plugin.feeds,
				episode,
				transcript,
				signal,
				this.plugin.device(),
			),
			signal,
		);
		return {
			body: this.renderBody(episode, parsed),
			completion: "Saved the transcript the feed publishes.",
			warns: false,
		};
	}

	private async transcribeAudio(
		episode: Episode,
		updateNotice: (message: string) => void,
		signal: AbortSignal,
	): Promise<Outcome> {
		await unlessAborted(refreshModels(this.plugin.settings.transcript.provider), signal);
		const run = this.runnable();
		if (typeof run === "string") throw new Error(run);
		const { choice, apiKey } = run;
		const { content, warnings } = await unlessAborted(
			transcribe({
				choice,
				apiKey,
				episode,
				plugin: this.plugin,
				signal,
				onProgress: updateNotice,
			}),
			signal,
		);
		return {
			body: this.renderBody(episode, content),
			completion: warnings.join(" ") || "Transcription completed and saved.",
			warns: warnings.length > 0,
		};
	}

	private renderBody(episode: Episode, transcript: ParsedTranscript): string {
		const { timestamp, transcript: settings } = this.plugin.settings;
		return renderTranscriptBody(transcript, {
			episode,
			device: this.plugin.device(),
			speakerTemplate: settings.diarization.speakerTemplate,
			timestamp: timestampStyle(timestamp.template),
			paragraphLength: settings.paragraphLength,
		});
	}

	private publishedTranscriptFailure(error: PublishedTranscriptError): string {
		if (this.refusal()) return error.message;
		const { label, server } = transcriptionChoice(this.plugin.settings);
		const offer = `${error.message} Run "${TRANSCRIBE_FROM_AUDIO_COMMAND}" to transcribe it with`;
		return server
			? `${offer} your ${label} instead.`
			: `${offer} ${label} instead, which uses your API credit.`;
	}

	private async saveTranscription(
		episode: Episode,
		transcriptBody: string,
		signal: AbortSignal,
	): Promise<void> {
		signal.throwIfAborted();
		const device = this.plugin.device();
		const renderedPath = transcriptPath(this.plugin.settings, episode, device);
		const path = renderedPath.text;
		const transcriptContent = TranscriptTemplateEngine(
			this.plugin.settings.transcript.template,
			episode,
			transcriptBody,
			device,
		);

		const vault = this.plugin.app.vault;

		// Create nested folders recursively. ensureFolderExists tolerates a
		// "Folder already exists" thrown when a case-insensitive lookup misses an
		// existing folder, which the old hand-rolled loop surfaced as a spurious
		// failure (the #87 class of bug).
		const directory = path.substring(0, path.lastIndexOf("/"));
		await ensureFolderExists(directory, vault, () => signal.throwIfAborted());
		signal.throwIfAborted();

		const file = vault.getAbstractFileByPath(path);

		if (!file) {
			signal.throwIfAborted();
			const newFile = await vault.create(path, transcriptContent.text);
			showTemplateWarnings(renderedPath, transcriptContent);
			// The note is saved, so only an unload stops it from opening.
			if (this.disposed) return;
			await openNote(this.plugin.app, newFile);
		} else if (file instanceof TFile && !isExternalFile(file)) {
			// File already exists - open it without overwriting
			signal.throwIfAborted();
			await openNote(this.plugin.app, file);
		} else {
			throw new Error("Expected a vault file at the transcript path.");
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.work.abort(
			new DOMException("PodNotes was unloaded during transcription.", "AbortError"),
		);
		for (const notice of this.activeNotices) {
			notice.dispose();
		}
		this.activeNotices.clear();
	}
}

/** `operation`'s outcome, or a rejection with the signal's reason once it aborts. */
function unlessAborted<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(toError(signal.reason, "PodNotes transcription was aborted."));
		signal.addEventListener("abort", onAbort, { once: true });
		if (signal.aborted) onAbort();
		void operation
			.then(resolve, (error: unknown) =>
				reject(toError(error, "PodNotes transcription failed.")),
			)
			.finally(() => signal.removeEventListener("abort", onAbort));
	});
}
