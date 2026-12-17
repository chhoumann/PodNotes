import { vaultFile } from "src/utility/vaultFile";
import type { EventRef, Menu, TAbstractFile } from "obsidian";
import { TFile } from "obsidian";
import { type LocalFileHost, playLocalFile } from "./playLocalFile";
import type { EpisodeMediaType } from "./types/Episode";
import { getMediaTypeFromPath, isAudioContainerExtension } from "./utility/mediaType";

export default function getContextMenuHandler(plugin: LocalFileHost): EventRef {
	const { app } = plugin;
	return app.workspace.on("file-menu", (menu: Menu, file: TAbstractFile) => {
		// TExternalFile also extends TFile, but only indexed vault files can be replayed by path.
		if (!(file instanceof TFile) || vaultFile(app.vault, file.path) !== file) return;

		if (isAudioContainerExtension(file.extension)) {
			addPlayLocalFileItem(menu, plugin, file, "audio", "Play as audio with PodNotes");
			addPlayLocalFileItem(menu, plugin, file, "video", "Play as video with PodNotes");
			return;
		}

		const mediaType = getMediaTypeFromPath(file.path);
		if (mediaType) addPlayLocalFileItem(menu, plugin, file, mediaType, "Play with PodNotes");
	});
}

function addPlayLocalFileItem(
	menu: Menu,
	plugin: LocalFileHost,
	file: TFile,
	mediaType: EpisodeMediaType,
	title: string,
): void {
	menu.addItem((item) =>
		item
			.setIcon("play")
			.setTitle(title)
			.onClick(() => playLocalFile(plugin, file, mediaType)),
	);
}
