import { TFile, type Vault } from "obsidian";

/** For mock vaults that index both files and folders. */
export function getFileByPath(
	this: Pick<Vault, "getAbstractFileByPath">,
	path: string,
): TFile | null {
	const file = this.getAbstractFileByPath(path);
	return file instanceof TFile ? file : null;
}
