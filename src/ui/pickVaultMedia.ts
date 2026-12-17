import { type LocalFileHost, playLocalFile } from "src/playLocalFile";
import { getMediaTypeFromPath } from "src/utility/mediaType";
import { PickerModal } from "./PickerModal";

export function pickVaultMedia(plugin: LocalFileHost): void {
	const { app } = plugin;
	new PickerModal(
		app,
		app.vault.getFiles().filter((file) => getMediaTypeFromPath(file.path)),
		(file) => file.path,
		"Play a vault file",
		(file) => void playLocalFile(plugin, file, getMediaTypeFromPath(file.path) ?? "audio"),
	).open();
}
