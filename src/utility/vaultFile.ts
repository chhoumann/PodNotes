import type { TAbstractFile, TFile, Vault } from "obsidian";

// Since 1.14.4 even a vault lookup can return a TExternalFile. Detect its
// public method without importing a constructor absent on older versions.
export function isExternalFile(file: TAbstractFile | null): boolean {
	return !!file && "getRealPath" in file;
}

export function vaultFile(vault: Vault, path: string): TFile | null {
	const file = vault.getFileByPath(path);
	return isExternalFile(file) ? null : file;
}
