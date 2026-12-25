import type { PluginHandle, SandboxApi } from "obsidian-e2e";
import type DownloadedEpisode from "../../src/types/DownloadedEpisode";
import type { Episode } from "../../src/types/Episode";
import type { LocalEpisode } from "../../src/types/LocalEpisode";
import encodePodnotesURI from "../../src/utility/encodePodnotesURI";
import { createLocalEpisode, evalJsonAsync, type PodNotesData } from "./harness";
import { jsLiteral, PLUGIN_ID, RELOAD_OPTIONS } from "./runtime";

export async function openMarkdownFile(
	obsidian: Parameters<typeof evalJsonAsync>[0],
	path: string,
): Promise<void> {
	const result = await evalJsonAsync<{
		activePath: string | null;
		error?: string;
		ok: boolean;
	}>(
		obsidian,
		`
		(async () => {
			const targetPath = ${jsLiteral(path)};
			let file = app.vault.getAbstractFileByPath(targetPath);
			if (!file) {
				const parentParts = targetPath.split("/").slice(0, -1);
				let current = "";
				for (const part of parentParts) {
					current = current ? current + "/" + part : part;
					if (!app.vault.getAbstractFileByPath(current)) {
						await app.vault.createFolder(current).catch(() => undefined);
					}
				}

				if (await app.vault.adapter.exists(targetPath)) {
					await app.vault.adapter.remove(targetPath);
				}

				file = await app.vault.create(targetPath, "");
			}

			if (!file) {
				return { ok: false, activePath: app.workspace.getActiveFile()?.path ?? null, error: "File not found." };
			}

			const leaf = app.workspace.getLeaf(true);
			await leaf.openFile(file);
			await app.workspace.revealLeaf(leaf);
			app.workspace.setActiveLeaf(leaf, { focus: true });

			return {
				ok: app.workspace.getActiveFile()?.path === targetPath,
				activePath: app.workspace.getActiveFile()?.path ?? null,
			};
		})()
	`,
	);

	if (!result.ok) {
		throw new Error(
			`Failed to open ${path}. Active file: ${result.activePath}. ${result.error ?? ""}`,
		);
	}
}

export async function seedRuntimeData(
	plugin: PluginHandle,
	sandbox: SandboxApi,
	episode: LocalEpisode,
	options: {
		currentEpisode?: Episode;
		defaultPlaybackRate?: number;
		note?: { path: string; template: string };
		played?: { duration: number; time: number };
		timestampTemplate?: string;
		legacyData?: boolean;
		legacySecrets?: { openAI?: string; deepgram?: string };
	} = {},
): Promise<void> {
	const placeholderEpisode = createLocalEpisode(
		"E2E Placeholder Episode",
		sandbox.path("placeholder.mp3"),
	);
	const localEpisodes = [episode];

	if (!options.currentEpisode) {
		localEpisodes.push(placeholderEpisode);
	}

	await plugin.updateDataAndReload<PodNotesData>((data) => {
		if (options.legacyData) {
			delete data.schemaVersion;
			data.legacyExtension = { enabled: true };
			data.openAIApiKey = options.legacySecrets?.openAI;
			data.diarizationApiKey = options.legacySecrets?.deepgram;
		}
		data.currentEpisode = options.currentEpisode ?? placeholderEpisode;
		data.defaultPlaybackRate = options.defaultPlaybackRate ?? 1;
		data.defaultVolume = 1;
		data.downloadedEpisodes = {
			[episode.podcastName]: [toDownloadedEpisode(episode)],
		};
		data.favorites = createPlaylist("Favorites", "lucide-star", []);
		data.localFiles = createPlaylist("Local Files", "folder", localEpisodes);
		data.playedEpisodes = options.played
			? {
					[episodeKey(episode)]: {
						title: episode.title,
						podcastName: episode.podcastName,
						time: options.played.time,
						duration: options.played.duration,
						finished: true,
					},
				}
			: {};
		data.playlists = {};
		data.queue = createPlaylist("Queue", "list-ordered", []);
		data.timestamp = {
			template: options.timestampTemplate ?? "- {{time}}",
			offset: 0,
		};
		if (options.note) {
			data.note = options.note;
		}
	}, RELOAD_OPTIONS);
}

function createPlaylist(
	name: string,
	icon: "folder" | "list-ordered" | "lucide-star",
	episodes: Episode[],
) {
	return {
		icon,
		name,
		episodes,
		shouldEpisodeRemoveAfterPlay: name === "Queue",
		shouldRepeat: false,
	};
}

function toDownloadedEpisode(episode: LocalEpisode): DownloadedEpisode {
	return {
		...episode,
		filePath: episode.filePath ?? episode.streamUrl,
		size: 1,
	};
}

function episodeKey(episode: Episode): string {
	return `${episode.podcastName}::${episode.title}`;
}

export async function setPlayback(
	obsidian: { dev: { evalJson: <T>(code: string) => Promise<T> } },
	{ currentTime, paused }: { currentTime: number; paused: boolean },
): Promise<void> {
	await obsidian.dev.evalJson(`
		(() => {
			const api = app.plugins.plugins.${PLUGIN_ID}.api;
			api.currentTime = ${jsLiteral(currentTime)};
			if (${jsLiteral(paused)}) {
				api.stop();
			} else {
				api.start();
			}
			return true;
		})()
	`);
}

export async function setVolume(
	obsidian: { dev: { evalJson: <T>(code: string) => Promise<T> } },
	value: number,
): Promise<void> {
	await obsidian.dev.evalJson(`
		(() => {
			app.plugins.plugins.${PLUGIN_ID}.api.volume = ${jsLiteral(value)};
			return true;
		})()
	`);
}

export function expectedTimestampLink(
	label: string,
	episode: LocalEpisode,
	time: number,
	endTime?: number,
): string {
	// Use the production encoder so this helper can never drift from the real wire format.
	const uri = encodePodnotesURI(episode, episode.filePath ?? episode.streamUrl, time, endTime);

	return `[${label}](${uri.href})`;
}
