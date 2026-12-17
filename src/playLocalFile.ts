import type { TFile } from "obsidian";
import { Notice } from "obsidian";
import { get } from "svelte/store";
import type PodNotes from "./main";
import type { EpisodeMediaType } from "./types/Episode";
import { localEpisodeFromFile } from "./utility/localEpisodeFromFile";

export type LocalFileHost = Pick<PodNotes, "app" | "library" | "player" | "showPlayer">;

export async function playLocalFile(
	plugin: LocalFileHost,
	file: TFile,
	mediaType: EpisodeMediaType,
): Promise<void> {
	const { app, library } = plugin;
	const { downloadedEpisodes, playedEpisodes } = library;
	// A file renamed after it was registered keeps the title it was registered under.
	const registeredHere = get(downloadedEpisodes)["local file"]?.find(
		(episode) => episode.filePath === file.path,
	);
	const localEpisode = {
		...localEpisodeFromFile(app, file, mediaType),
		...(registeredHere && { title: registeredHere.title }),
	};

	// Local Files mirrors downloadedEpisodes, so this one write lists the file.
	const replacedFilePath = downloadedEpisodes.addEpisode(localEpisode, file.path, file.stat.size);
	if (replacedFilePath) {
		new Notice(
			`A local file named "${file.basename}" was already tracked at "${replacedFilePath}". It has been replaced by "${file.path}".`,
		);
	}

	if (playedEpisodes.get(localEpisode)?.finished) {
		playedEpisodes.markAsUnplayed(localEpisode);
	}

	plugin.player.play(localEpisode);

	await plugin.showPlayer();
}
