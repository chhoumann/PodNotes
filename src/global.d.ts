import type { App, EventRef, Vault } from "obsidian";

interface App2 extends App {
	plugins: {
		manifests: Record<string, unknown>;
		plugins: Record<string, unknown>;
	};
	setting: {
		open(): void;
		openTabById(id: string): void;
	};
	vault: Vault & {
		/** Not in the public types: any change Obsidian sees to a path, config files included. */
		on(name: "raw", callback: (path: string) => unknown): EventRef;
	};
}

export default App2;

declare global {
	const app: App2;
}

declare module "*.svelte" {
	import type { Component } from "svelte";
	const component: Component;
	export default component;
}
