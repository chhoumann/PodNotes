import { vaultFile } from "src/utility/vaultFile";
import type { TFile, Vault } from "obsidian";
import { ensureFolderExists } from "./ensureFolderExists";

export async function createFileIfNotExists(
	vault: Vault,
	path: string,
	content: string,
): Promise<{ file: TFile; created: boolean }> {
	const folderPath = path.split("/").slice(0, -1).join("/");
	await ensureFolderExists(folderPath, vault);

	try {
		return { file: await vault.create(path, content), created: true };
	} catch (error) {
		// A racing create may have won between the check and here; treat an
		// already-existing file as success rather than surfacing an error.
		const raced = vaultFile(vault, path);
		if (raced) {
			return { file: raced, created: false };
		}
		throw error;
	}
}
