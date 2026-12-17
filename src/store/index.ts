// `src/store` is the single import surface for the store layer. Every slice belongs
// to the one LibraryStore that `main.ts` creates.
export { sanitizeEpisodeListLimit } from "src/utility/episodeListLimit";
export { LibraryStore, type LibraryHost, type PlayerSettings } from "./LibraryStore";
export {
	dedupeEpisodesByKey,
	findLocalEpisode,
	type PlayedEpisodesStore,
	type QueuePlacement,
	type QueueStore,
	reorderEpisodes,
} from "./slices";
export type { DownloadsStore } from "./downloads";
