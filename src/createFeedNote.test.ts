import { getFileByPath } from "../tests/mocks/vault";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SecretStorage, TFile } from "obsidian";
import createFeedNote, { type FeedNoteHost } from "./createFeedNote";
import { NO_DEVICE } from "../tests/mocks/services";
import { FeedRepository } from "./services/FeedRepository";
import { FeedUrlRepository } from "./services/FeedUrlRepository";
import { resolveFeedUrl } from "./services/privateFeeds";
import { privateFeedPlaceholder } from "./utility/privateFeedUrl";
import { MemoryStorage, stubLegacyStorage } from "../tests/mocks/feeds";
import type { PodcastFeed } from "./types/PodcastFeed";

// A feed with every metadata field already populated, so createFeedNote's
// enrichFeed short-circuits and never hits the network in these tests.
const fullFeed: PodcastFeed = {
	title: "My Show: A Podcast",
	url: "https://example.com/feed.xml",
	artworkUrl: "https://example.com/art.png",
	link: "https://example.com",
	description: "A description",
	author: "Jane Doe",
};

/** The plugin a test describes, on a device without private feeds. */
let plugin: FeedNoteHost;
const usePlugin = (fake: object) => {
	plugin = { device: () => NO_DEVICE, ...fake } as unknown as FeedNoteHost;
};

const EXPECTED_PATH = "PodNotes/Podcasts/My Show A Podcast.md";

// The real obsidian TFile type has a 0-arg constructor; build one and attach a
// path so `instanceof TFile` holds and `file.path` reads back in assertions.
function makeTFile(path: string): TFile {
	const file = new TFile();
	(file as { path: string }).path = path;
	return file;
}

function setupVault(options: {
	initial?: string[];
	createImpl?: (path: string, content: string) => Promise<TFile>;
}) {
	const files = new Set(options.initial ?? []);
	const created: { path: string; content: string }[] = [];
	const opened: string[] = [];

	const create =
		options.createImpl ??
		(async (path: string, content: string) => {
			if (files.has(path)) throw new Error("File already exists.");
			files.add(path);
			created.push({ path, content });
			return makeTFile(path);
		});

	const app = {
		vault: {
			getAbstractFileByPath: (path: string) => (files.has(path) ? makeTFile(path) : null),
			getFileByPath,
			create: vi.fn(create),
			createFolder: vi.fn(async (path: string) => {
				files.add(path);
			}),
		},
		workspace: {
			getActiveViewOfType: () => null,
			getLeaf: () => ({
				openFile: (file: TFile) => opened.push(file.path),
			}),
		},
	};

	// Keep the settings the test already set up.
	usePlugin({ ...plugin, app });

	return { files, created, opened };
}

beforeEach(() => {
	usePlugin({
		settings: {
			feedNote: {
				path: "PodNotes/Podcasts/{{podcast}}.md",
				template: "type: podcast\npodcast: {{podcast}}\n",
			},
		},
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("createFeedNote", () => {
	it("creates the note at the sanitized basename derived from the feed title", async () => {
		const { created, opened } = setupVault({});

		await createFeedNote(plugin, fullFeed);

		expect(created).toHaveLength(1);
		expect(created[0].path).toBe(EXPECTED_PATH);
		expect(opened).toContain(EXPECTED_PATH);
	});

	it("opens the existing note instead of creating a duplicate", async () => {
		const { created, opened } = setupVault({ initial: [EXPECTED_PATH] });

		await createFeedNote(plugin, fullFeed);

		expect(created).toHaveLength(0);
		expect(opened).toContain(EXPECTED_PATH);
	});

	it("treats a create that loses a race as success (opens the winner)", async () => {
		// Simulate another invocation winning between our existence check and
		// create(): the file is absent at check time, but create() throws
		// "already exists" because a competing create wrote it first.
		const racedFiles = new Set<string>();
		const opened: string[] = [];

		const app = {
			vault: {
				getAbstractFileByPath: (path: string) =>
					racedFiles.has(path) ? makeTFile(path) : null,
				getFileByPath,
				create: vi.fn(async (path: string) => {
					racedFiles.add(path);
					throw new Error("File already exists.");
				}),
				createFolder: vi.fn(async () => {}),
			},
			workspace: {
				getActiveViewOfType: () => null,
				getLeaf: () => ({
					openFile: (file: TFile) => opened.push(file.path),
				}),
			},
		};
		usePlugin({ ...plugin, app });

		await expect(createFeedNote(plugin, fullFeed)).resolves.toBeUndefined();
		expect(opened).toContain(EXPECTED_PATH);
	});

	it("caps a very long feed title so creation can't trip ENAMETOOLONG (#22)", async () => {
		const { created } = setupVault({});

		await createFeedNote(plugin, { ...fullFeed, title: "Z".repeat(400) });

		expect(created).toHaveLength(1);
		const basename = created[0].path.split("/").pop() ?? "";
		expect(created[0].path.startsWith("PodNotes/Podcasts/")).toBe(true);
		expect(basename.endsWith(".md")).toBe(true);
		expect(basename.length).toBeLessThanOrEqual(255);
		expect(basename.length).toBeLessThan(400);
	});

	it.each([
		["a saved podcast's", false],
		["a private podcast's", true],
	])("fills %s missing website from its feed", async (_, isPrivate) => {
		const privateUrl = "https://example.com/feed.xml?auth=s3cret";
		stubLegacyStorage();
		const feedUrls = new FeedUrlRepository(new SecretStorage());
		const saved: PodcastFeed = isPrivate
			? {
					title: fullFeed.title,
					url: privateFeedPlaceholder(fullFeed.title),
					urlSecretId: feedUrls.store(privateUrl),
					artworkUrl: "",
				}
			: { title: fullFeed.title, url: fullFeed.url, artworkUrl: "" };
		const load = vi.fn(async (_url: string) => ({
			feed: { title: "Channel", siteUrl: "https://example.com/show" },
			episodes: [],
		}));
		const feeds = new FeedRepository({
			load: (url) => load(url),
			resolveUrl: (feed) => resolveFeedUrl(feed, feedUrls),
			storage: new MemoryStorage(),
			now: Date.now,
		});
		feeds.setSubscriptions({ [saved.title]: saved });
		usePlugin({
			...plugin,
			feeds,
			settings: {
				feedNote: { path: "PodNotes/Podcasts/{{podcast}}.md", template: "{{url}}" },
			},
		});
		const { created } = setupVault({});

		await createFeedNote(plugin, { ...saved });

		expect(load).toHaveBeenCalledWith(isPrivate ? privateUrl : saved.url);
		expect(created[0].content).toBe("https://example.com/show");
	});

	it("does nothing when no feed-note path/template is configured", async () => {
		usePlugin({
			settings: { feedNote: { path: "", template: "" } },
		});
		const { created } = setupVault({});

		await createFeedNote(plugin, fullFeed);

		expect(created).toHaveLength(0);
	});
});
