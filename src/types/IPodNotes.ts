import type { IAPI } from "src/API/IAPI";
import type { PlayerController } from "src/player/PlayerController";
import type { CaptureService } from "src/services/CaptureService";
import type { FeedRepository } from "src/services/FeedRepository";
import type { FeedUrlRepository } from "src/services/FeedUrlRepository";
import type { Device } from "src/services/privateFeeds";
import type { TranscriptionService } from "src/services/TranscriptionService";
import type { LibraryStore } from "src/store";
import type { Navigation } from "src/ui/PodcastView/Navigation";
import type { Readable } from "svelte/store";
import type { IPodNotesSettings } from "./IPodNotesSettings";

export interface IPodNotes {
	settings: IPodNotesSettings;
	api: IAPI;
	player: PlayerController;
	feeds: FeedRepository;
	feedUrls: FeedUrlRepository;
	navigation: Navigation;
	library: LibraryStore;
	capture: CaptureService;
	online: Readable<boolean>;
	saveSettings(): Promise<void>;
	device(): Device;
	showPlayer(): Promise<void>;
	openSettingsTab(): void;
	setAutoQueue(enabled: boolean): void;
	getTranscriptionService(): TranscriptionService;
}
