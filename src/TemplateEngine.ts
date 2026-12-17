import { htmlToMarkdown } from "obsidian";
import type { IAPI } from "src/API/IAPI";
import type { Episode } from "src/types/Episode";
import type { IPodNotesSettings } from "src/types/IPodNotesSettings";
import type { PodcastFeed } from "src/types/PodcastFeed";
import getUrlExtension from "./utility/getUrlExtension";
import { formatDate } from "./utility/formatDate";
import { formatDuration } from "./utility/formatDuration";
import { formatEpisodeNumber } from "./utility/formatEpisodeNumber";
import { fuzzySearch } from "./utility/fuzzySearch";
import { parseEpisodeNumberFromTitle } from "./utility/parseEpisodeNumber";
import buildEpisodeResumeLink from "./utility/buildEpisodeResumeLink";
import addExtension from "./utility/addExtension";
import { enforceMaxPathLength } from "./utility/enforceMaxPathLength";
import { isLocalFile } from "./utility/isLocalFile";
import type { PodcastSegmentTimes } from "./utility/podcastSegment";
import type { Chapter } from "./types/Chapter";
import { normalizeChapters } from "./utility/normalizeChapters";
import { isFetchableUrl } from "./utility/assertFetchableUrl";
import {
	type Device,
	vaultSafeLinkTarget,
	withoutPrivateFeedAddresses,
} from "./services/privateFeeds";

// Each tag is either a literal string or a function taking at most one argument
// (the raw text after the leading colon, e.g. the format in {{date:YYYY}}). The
// engine never passes more than one argument; commas are part of that argument.
type TagValue = string | ((arg?: string) => string);

interface Tags {
	[tag: string]: TagValue;
}

type AddTagFn = (tag: Lowercase<string>, value: TagValue) => void;
/** Adds a warning to the render in progress, as a tag that renders another template does. */
type WarnFn = (warnings: string[]) => void;
type ReplacerFn = (template: string) => Rendered;

/**
 * A rendered template and what was wrong with it. Rendering never shows anything:
 * rows and previews render on every change, so only a user's action, such as
 * creating a note, shows the warnings.
 */
export interface Rendered {
	text: string;
	/** One message per unknown tag, which stays in `text` as typed. */
	warnings: string[];
}

// The optional argument group uses `.*?` (zero-or-more), so a bare trailing
// colon ({{date:}}) is captured AS the argument group (params === ":") rather
// than being absorbed into the tag id - which previously yielded tagId "date:",
// an unknown tag, and a spurious "invalid tag" warning (NT-05/CH-09).
const TEMPLATE_TAG_REGEX = /\{\{(.*?)(:\s*.*?)?\}\}/g;

export interface NoteTemplateContext {
	device: Device;
	/** For the parent feed's artwork and the feed note {{podcastlink}} points at. */
	settings: Pick<IPodNotesSettings, "savedFeeds" | "feedNote">;
	chapters?: Chapter[];
}

export interface TimestampTemplateContext {
	device: Device;
	api: Pick<IAPI, "getPodcastTimeFormatted" | "getPodcastSegmentFormatted">;
	/** Seconds {{time}} lies before the current position. */
	offset: number;
	segment?: PodcastSegmentTimes;
}

export function templateHasTag(template: string, tag: Lowercase<string>): boolean {
	return Array.from(template.matchAll(TEMPLATE_TAG_REGEX)).some(
		([, tagId]) => tagId.toLowerCase() === tag,
	);
}

// A title names the placeholder only when it cannot spell the feed's address:
// it holds no character reference or percent escape, and redaction leaves it
// alone as text, where trailing punctuation cannot pass an address off as a
// distinct whole-field URL.
function feedRedactionContext(feed: PodcastFeed, device: Device) {
	const title = ` ${feed.title} `;
	const named =
		!/&#|&\w+;|%[\da-f]{2}/i.test(title) &&
		withoutPrivateFeedAddresses([title, { feedUrl: feed.url }] as const, device)[0] === title;
	return { feedUrl: feed.url, podcastName: named ? feed.title : "" };
}

function withoutFeedAddresses(feed: PodcastFeed, device: Device): PodcastFeed {
	return withoutPrivateFeedAddresses([feed, { feedUrl: feed.url }] as const, device)[0];
}

function useTemplateEngine(device: Device): Readonly<[ReplacerFn, AddTagFn, WarnFn]> {
	const tags: Tags = {};
	let warnings: string[] = [];

	function addTag(tag: Lowercase<string>, value: TagValue): void {
		tags[tag] = value;
	}

	function replacer(template: string): Rendered {
		warnings = [];
		const text = withoutPrivateFeedAddresses(template, device).replace(
			TEMPLATE_TAG_REGEX,
			(match: string, tagId: string, params: string) => {
				const tagValue = tags[tagId.toLowerCase()];
				if (tagValue === null || tagValue === undefined) {
					const [similarTag] = fuzzySearch(tagId, Object.keys(tags), (tag) => tag, {
						findAllMatches: false,
					});

					warnings.push(
						`Tag ${tagId} is invalid.${
							similarTag === undefined ? "" : ` Did you mean ${similarTag}?`
						}`,
					);
					return match;
				}

				if (typeof tagValue === "function") {
					// Everything after the leading colon is a single argument. A bare
					// trailing colon ({{date:}}) means "use the tag default", same as a
					// bare {{date}} - not an empty format string (NT-05/CH-09). Only an
					// EMPTY argument is collapsed; a whitespace argument ({{description: }})
					// is preserved so the obscure space-prepend usage still works.
					const arg = params ? params.slice(1) : "";
					if (arg === "") {
						return tagValue();
					}

					// No tag takes more than one argument, and splitting on "," would
					// corrupt format strings that legitimately contain commas
					// (e.g. {{currentDate:MMMM D, YYYY}}).
					return tagValue(arg);
				}

				return tagValue;
			},
		);
		return { text, warnings };
	}

	return [replacer, addTag, (more) => warnings.push(...more)] as const;
}

/**
 * Resolve the episode number for templates: prefer the value captured at parse
 * time (from `<itunes:episode>` or the title), then fall back to a title parse so
 * persisted/older episode snapshots that predate the stored field (e.g. a restored
 * `currentEpisode`) still resolve `{{episodeNumber}}`.
 */
function resolveEpisodeNumber(episode: Episode): number | undefined {
	return episode.episodeNumber ?? parseEpisodeNumberFromTitle(episode.title);
}

/**
 * Build a tag that strips file-name-illegal characters from `rawValue` and, when
 * the tag is used with an argument (e.g. `{{title:_}}`), collapses whitespace to
 * that replacement. Shared by the file-name {{title}}/{{podcast}} tags.
 */
type FileNameSanitizer = (value: string) => string;

function legalizedNameTag(
	rawValue: string,
	sanitizeFileName: FileNameSanitizer = replaceIllegalFileNameCharactersInString,
): TagValue {
	return (whitespaceReplacement?: string) => {
		const legal = sanitizeFileName(rawValue);
		return whitespaceReplacement ? legal.replace(/\s+/g, whitespaceReplacement) : legal;
	};
}

/**
 * Register the file-name-safe episode tags shared by every path/transcript
 * template engine: {{title}} and {{podcast}} (illegal-character-stripped, with an
 * optional whitespace-replacement arg), {{date}} (episode publish date),
 * {{currentdate}}, and {{episodenumber}}. NoteTemplateEngine intentionally does
 * NOT use this - there {{title}} is the raw episode title, not a file name.
 */
function addEpisodeFileNameTags(
	addTag: AddTagFn,
	episode: Episode,
	sanitizeFileName: FileNameSanitizer = replaceIllegalFileNameCharactersInString,
): void {
	addTag("title", legalizedNameTag(episode.title, sanitizeFileName));
	addTag("podcast", legalizedNameTag(episode.podcastName, sanitizeFileName));
	addEpisodeDateTags(addTag, episode);
}

function addEpisodeDateTags(addTag: AddTagFn, episode: Episode): void {
	addTag("date", (format = "YYYY-MM-DD") =>
		episode.episodeDate ? formatDate(episode.episodeDate, format) : "",
	);
	// The current date the note is created on, distinct from {{date}} (the episode
	// publish date). Supports the same Moment.js format arg. See issue #75.
	addTag("currentdate", (format = "YYYY-MM-DD") => formatDate(new Date(), format));
	// Episode number from <itunes:episode>, else best-effort from the title. See #34.
	addTag("episodenumber", (pad?: string) =>
		formatEpisodeNumber(resolveEpisodeNumber(episode), pad),
	);
}

// Episode duration from <itunes:duration>. See issue #88.
function durationTag(episode: Episode): TagValue {
	return (format?: string) =>
		episode.duration !== undefined ? formatDuration(episode.duration, format) : "";
}

function formatChapterTitle(title: string): string {
	return title.replace(/\s+/g, " ").trim();
}

/**
 * Encode plain text for an arbitrary Markdown body position. The template engine
 * cannot know whether a tag is placed at the start of a line, after text that can
 * become a Setext heading, or inside another Markdown construct, so every
 * CommonMark/Obsidian punctuation character that can change structure is escaped
 * everywhere. Quotes, colons, commas, and other inert prose punctuation remain
 * readable in source; all escapes render as the original visible characters.
 *
 * Ampersands must be encoded before producing the angle-bracket entities. This
 * preserves a literal input such as `&lt;` instead of letting it decode into `<`.
 * Input backslashes and slash-escaped punctuation are handled in one replacement,
 * so a punctuation character after n input backslashes always has 2n + 1 slashes.
 */
function escapeMarkdownText(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/[\\`*_{}[\]()#+.!|=~$%^-]/g, "\\$&");
}

/**
 * Collapse a feed-controlled title/author to one line, then encode it as plain
 * Markdown body text. This blocks both inline constructs and line-leading block
 * constructs regardless of where a user places the tag in a body template.
 *
 * This is not a YAML or JavaScript string encoder. The built-in templates keep
 * these metadata tags out of frontmatter and executable code, and custom templates
 * must maintain that context boundary.
 */
function escapeMarkdownBodyText(text: string): string {
	// eslint-disable-next-line no-control-regex -- Control characters must be collapsed before feed text enters Markdown.
	const singleLine = text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
	return escapeMarkdownText(singleLine);
}

/**
 * Render inert any executable Dataview code fence (```dataviewjs / ```dataview,
 * including ~~~ fences) that a feed smuggled through `htmlToMarkdown`, in ANY
 * Markdown container - top level, blockquote, callout, or list item - so the
 * blockquote/list-indent nesting `htmlToMarkdown` produces cannot hide it.
 *
 * A run of three or more fence characters immediately followed by one of these
 * language tokens only ever occurs as a code-fence info string, so rewriting that
 * token to a non-executable one is always safe regardless of container or whether
 * the fence is technically the opener or closer; ordinary code blocks and the rest
 * of the show-note formatting are left intact. Feed content is never a legitimate
 * source of executable Dataview (a feed cannot author a query against the reader's
 * vault), so this has no false positives on genuine show notes.
 */
function neutralizeExecutableCodeBlocks(markdown: string): string {
	return markdown.replace(/(`{3,}|~{3,})[ \t]*(?:dataviewjs|dataview)\b/gi, "$1text");
}

/**
 * Escape `![` so feed text cannot form a live Markdown embed. Balanced escaping:
 * an even run of backslashes before `![` leaves the embed live, so one more is
 * added; an odd run already escapes it and is left alone.
 */
function neutralizeMarkdownEmbeds(markdown: string): string {
	return markdown.replace(/\\*!\[/g, (match) => {
		const slashCount = match.length - 2;
		const safeSlashCount = slashCount % 2 === 0 ? slashCount + 1 : slashCount;
		return `${"\\".repeat(safeSlashCount)}![`;
	});
}

/**
 * Convert feed-controlled HTML to Markdown and render any executable Dataview code
 * fence inert. `htmlToMarkdown` strips active HTML (scripts, `javascript:`), and
 * this additionally closes the `<pre><code class="language-dataviewjs">` ->
 * ```dataviewjs code-execution path.
 *
 * Legitimate text formatting, links, and ordinary code blocks are preserved.
 * Active media elements (img/audio/video/source/iframe/object/embed/link) are
 * removed before conversion, and Markdown image embeds are neutralized after it,
 * so opening a generated note cannot make a browser-managed request to a
 * feed-selected local/private target - those renders never pass PodNotes'
 * network gate. Inline Dataview queries (`= ...`/`$= ...`) are a known residual
 * of the same speculative, Dataview-must-be-installed class and are not
 * rewritten here to avoid mangling legitimate inline code in programming show
 * notes.
 */
function feedHtmlToMarkdown(html: string, source: object, device: Device): string {
	const document = new DOMParser().parseFromString(html, "text/html");
	for (const element of document.querySelectorAll(
		"img, audio, video, source, iframe, object, embed, link",
	)) {
		const alt = element.tagName === "IMG" ? (element.getAttribute("alt") ?? "").trim() : "";
		element.replaceWith(document.createTextNode(alt));
	}
	// Entities can spell out a private feed address, so redact the decoded text.
	const nodes = [document.body, ...document.body.querySelectorAll("*")].flatMap((element) => [
		...element.attributes,
		...element.childNodes,
	]);
	const [, values] = withoutPrivateFeedAddresses(
		[source, nodes.map((node) => node.nodeValue)],
		device,
	);
	nodes.forEach((node, index) => (node.nodeValue = values[index]));
	return neutralizeMarkdownEmbeds(
		neutralizeExecutableCodeBlocks(htmlToMarkdown(document.body.innerHTML)),
	);
}

function joinLines(lines: string[], prependToLines?: string): string {
	return (prependToLines ? lines.map((line) => `${prependToLines}${line}`) : lines).join("\n");
}

function formatTemplateChapters(chapters: Chapter[] | undefined, prependToLines?: string): string {
	const lines = normalizeChapters(chapters ?? []).map((chapter) => {
		const title = formatChapterTitle(chapter.title);
		const escapedTitle = title ? ` ${escapeMarkdownText(title)}` : "";

		return `- ${formatDuration(chapter.startTime)}${escapedTitle}`;
	});

	return joinLines(lines, prependToLines);
}

/**
 * Resolve {{url}}/{{episodeurl}}. A genuine local-file episode stores a
 * vault-generated wikilink in `url` that must pass through verbatim (sanitizing it
 * would break the link). That trust is gated on the plugin-set `filePath` - a feed
 * cannot forge it (only `getContextMenuHandler` sets it; `feedParser` never does) -
 * NOT on `podcastName === "local file"` alone, which an attacker controls via the
 * feed <title> and could otherwise use to skip sanitization (P1, PR #228 review).
 * Every other (feed) episode's url is attacker-controlled and is sanitized so it
 * cannot inject Markdown/wikilinks on the bare `{{url}}` line.
 */
export function resolveEpisodeUrl(episode: Episode): string {
	return isLocalFile(episode) && episode.filePath
		? episode.url
		: sanitizeUrlForTemplate(episode.url);
}

export function NoteTemplateEngine(
	template: string,
	liveEpisode: Episode,
	{ device, settings, chapters: liveChapters }: NoteTemplateContext,
): Rendered {
	const [replacer, addTag, warn] = useTemplateEngine(device);
	const parentFeed = settings.savedFeeds[liveEpisode.podcastName];
	const [episode, chapters, feedArtwork] = withoutPrivateFeedAddresses(
		[liveEpisode, liveChapters, parentFeed?.artworkUrl] as const,
		device,
	);

	const episodeUrl = resolveEpisodeUrl(episode);

	addTag("title", escapeMarkdownBodyText(episode.title));
	addTag("description", (prependToLines?: string) =>
		joinLines(
			// reduce multiple new lines
			feedHtmlToMarkdown(episode.description, liveEpisode, device)
				.replace(/\n{3,}/g, "\n\n")
				.split("\n"),
			prependToLines,
		),
	);
	addTag("content", (prependToLines?: string) =>
		joinLines(
			feedHtmlToMarkdown(episode.content, liveEpisode, device).split("\n"),
			prependToLines,
		),
	);
	addTag("safetitle", replaceIllegalFileNameCharactersInString(episode.title));
	addTag("stream", sanitizePortableResourceUrl(episode.streamUrl));
	addTag("url", episodeUrl);
	addEpisodeDateTags(addTag, episode);
	addTag("duration", durationTag(episode));
	// The chapters, fetched before note creation when the template
	// asks for them. Empty when the episode has none or fetching fails.
	addTag("chapters", (prependToLines?: string) =>
		formatTemplateChapters(chapters, prependToLines),
	);
	addTag("podcast", replaceIllegalFileNameCharactersInString(episode.podcastName));
	addTag("artwork", sanitizePortableResourceUrl(episode.artworkUrl ?? ""));

	// Feed-scoped tags so an episode note can reference its parent podcast feed
	// without changing the meaning of the existing {{url}}/{{artwork}} tags
	// (which always describe the episode itself). See issue #163.
	addTag("episodeurl", episodeUrl);
	addTag("episodeartwork", sanitizePortableResourceUrl(episode.artworkUrl ?? ""));
	addTag(
		"feedurl",
		sanitizeUrlForTemplate(vaultSafeLinkTarget(liveEpisode, liveEpisode.feedUrl, device) ?? ""),
	);
	addTag("feedartwork", sanitizePortableResourceUrl(feedArtwork ?? episode.artworkUrl ?? ""));
	// A ready-made wikilink to the parent feed's note, pointing at the same file
	// createFeedNote writes (derived from the feed-note path setting).
	addTag("podcastlink", () => {
		const link = getFeedNoteWikilink(episode.podcastName, settings.feedNote.path, device);
		warn(link.warnings);
		return link.text;
	});
	// A clickable obsidian://podnotes deep link that reopens this episode in the
	// player and resumes from the last played location (or the start if it has
	// never been played). The resume point is resolved at click time, not baked
	// in here, so a single templated link always jumps to where you left off.
	// Empty when the episode has no feed/file URL to address it by. See issue #35.
	addTag("episodelink", (label?: string) => {
		const link = buildEpisodeResumeLink(liveEpisode, device);
		return label === undefined || !link ? link : `[${escapeMarkdownText(label)}](${link})`;
	});

	return replacer(template);
}

export function TimestampTemplateEngine(
	template: string,
	{ device, api, offset, segment }: TimestampTemplateContext,
): Rendered {
	const [replacer, addTag] = useTemplateEngine(device);

	// Without a segment, {{segment}} renders the current time as {{time}} does.
	const timeTag =
		(linkify: boolean, segment?: PodcastSegmentTimes): TagValue =>
		(format = "HH:mm:ss") =>
			segment
				? api.getPodcastSegmentFormatted(
						format,
						segment.startTime,
						segment.endTime,
						linkify,
					)
				: api.getPodcastTimeFormatted(format, linkify, offset);

	addTag("time", timeTag(false));
	addTag("linktime", timeTag(true));
	addTag("segment", timeTag(false, segment));
	addTag("linksegment", timeTag(true, segment));

	return replacer(template);
}

export function FilePathTemplateEngine(
	template: string,
	episode: Episode,
	device: Device,
	sanitizeFileName: FileNameSanitizer = replaceIllegalFileNameCharactersInString,
): Rendered {
	const [replacer, addTag] = useTemplateEngine(device);

	addEpisodeFileNameTags(addTag, withoutPrivateFeedAddresses(episode, device), sanitizeFileName);

	return replacer(template);
}

export function DownloadPathTemplateEngine(
	template: string,
	episode: Episode,
	device: Device,
): Rendered {
	// Removing the template extension, as this is added automatically depending on
	// file type. Anchor the strip at end-of-string: getUrlExtension returns the
	// FIRST '.ext' followed by '?'/'#'/end, which need not be the trailing one, so
	// a positional `.replace(ext, "")` could corrupt a folder name that happens to
	// contain the same string earlier in the path (#DL-04).
	// getUrlExtension returns letters and digits only, so the extension needs no escaping.
	const templateExtension = getUrlExtension(template);
	const templateWithoutExtension = templateExtension
		? template.replace(new RegExp(`\\.${templateExtension}$`, "i"), "")
		: template;

	const [replacer, addTag] = useTemplateEngine(device);

	addEpisodeFileNameTags(addTag, withoutPrivateFeedAddresses(episode, device));

	return replacer(templateWithoutExtension);
}

export function TranscriptTemplateEngine(
	template: string,
	liveEpisode: Episode,
	liveTranscription: string,
	device: Device,
): Rendered {
	const [replacer, addTag] = useTemplateEngine(device);
	const [episode, transcription] = withoutPrivateFeedAddresses(
		[liveEpisode, liveTranscription] as const,
		device,
	);

	addEpisodeFileNameTags(addTag, episode);
	addTag("duration", durationTag(episode));
	addTag("transcript", transcription);
	addTag("description", (prependToLines?: string) =>
		joinLines(
			feedHtmlToMarkdown(episode.description, liveEpisode, device).split("\n"),
			prependToLines,
		),
	);
	addTag("url", resolveEpisodeUrl(episode));
	addTag("artwork", sanitizePortableResourceUrl(episode.artworkUrl ?? ""));

	return replacer(template);
}

export function FeedNoteTemplateEngine(
	template: string,
	liveFeed: PodcastFeed,
	device: Device,
): Rendered {
	const [replacer, addTag] = useTemplateEngine(device);
	const context = feedRedactionContext(liveFeed, device);
	const [feed] = withoutPrivateFeedAddresses([liveFeed, context] as const, device);

	const safeTitle = replaceIllegalFileNameCharactersInString(feed.title);

	// In a feed note the subject is the feed, so {{url}}/{{artwork}} describe the
	// feed (mirroring how they describe the episode in NoteTemplateEngine). The raw
	// {{title}}/{{author}} are feed-controlled, so they are neutralized so a crafted
	// feed cannot inject Markdown/HTML into the note body.
	addTag("title", escapeMarkdownBodyText(feed.title));
	addTag("safetitle", safeTitle);
	addTag("podcast", safeTitle);
	// URL tags are sanitized so they stay safe as Markdown link/image targets and
	// inside quoted YAML frontmatter scalars (the default feed template uses both).
	// A well-formed URL never contains the characters this neutralizes.
	addTag("url", sanitizeUrlForTemplate(feed.link ?? ""));
	addTag(
		"feedurl",
		sanitizeUrlForTemplate(vaultSafeLinkTarget(liveFeed, liveFeed.url, device) ?? ""),
	);
	addTag("artwork", sanitizePortableResourceUrl(feed.artworkUrl ?? ""));
	addTag("feedartwork", sanitizePortableResourceUrl(feed.artworkUrl ?? ""));
	addTag("author", escapeMarkdownBodyText(feed.author ?? ""));
	addTag("description", (prependToLines?: string) =>
		joinLines(
			feedHtmlToMarkdown(feed.description ?? "", context, device)
				.replace(/\n{3,}/g, "\n\n")
				.split("\n"),
			prependToLines,
		),
	);
	addTag("date", (format = "YYYY-MM-DD") => formatDate(new Date(), format));

	return replacer(template);
}

export function FeedFilePathTemplateEngine(
	template: string,
	feed: PodcastFeed,
	device: Device,
): Rendered {
	const [replacer, addTag] = useTemplateEngine(device);

	const nameTag = legalizedNameTag(withoutFeedAddresses(feed, device).title);
	addTag("title", nameTag);
	addTag("podcast", nameTag);
	addTag("date", (format = "YYYY-MM-DD") => formatDate(new Date(), format));

	return replacer(template);
}

/**
 * Build the wikilink an episode's {{podcastlink}} emits to its feed note,
 * derived from the configured feed-note path so it points at the exact file
 * `createFeedNote` writes. When that path has a folder the link is
 * path-qualified (`[[folder/Name|Name]]`) so it can never resolve to an
 * unrelated note that happens to share the basename; otherwise a plain
 * `[[Name]]` is used. Falls back to the sanitized feed name when no feed-note
 * path is configured.
 */
export function getFeedNoteWikilink(
	feedTitle: string,
	feedNotePath: string,
	device: Device,
): Rendered {
	const fallback = replaceIllegalFileNameCharactersInString(feedTitle);
	const path = feedNotePath.trim();

	if (!path) return { text: `[[${fallback}]]`, warnings: [] };

	const { text: rendered, warnings } = FeedFilePathTemplateEngine(
		path,
		{
			title: feedTitle,
			url: "",
			artworkUrl: "",
		},
		device,
	);
	// Apply the same length cap createFeedNote uses (#22) so the link targets the
	// exact file written even when a long feed title is truncated. Mirror its
	// `enforceMaxPathLength(addExtension(...))` derivation, then drop the .md.
	const capped = enforceMaxPathLength(addExtension(rendered, "md"));
	const linkPath = capped.replace(/\.md$/i, "").trim();
	const basename = linkPath.split("/").pop()?.trim() || fallback;

	return {
		text: linkPath.includes("/") ? `[[${linkPath}|${basename}]]` : `[[${basename}]]`,
		warnings,
	};
}

/**
 * Make a feed-controlled URL safe to embed as a Markdown link/image target, a
 * bare-line autolink, and a double-quoted YAML scalar. A well-formed URL never
 * contains whitespace, control characters, quotes, backslashes, backticks,
 * angle brackets, or parentheses/square brackets - all of which would let a
 * crafted value break out of `![](...)` / `[](...)`, inject extra lines, or
 * terminate a quoted YAML scalar. They are percent-encoded (not stripped) so
 * legitimate URLs keep working while malicious feed values are neutralized; the
 * scheme/path separators (`:` `/` `?` `&` `=` `#` `%`) are preserved so real
 * URLs are unchanged.
 */
function sanitizeUrlForTemplate(url: string): string {
	// eslint-disable-next-line no-control-regex -- URL control characters must be encoded before interpolation.
	return url.replace(/[\u0000-\u0020"'`()[\]<>\\]/g, (char) => {
		return `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;
	});
}

/**
 * URL for a browser-managed media/artwork reference in a generated note (the
 * default template embeds {{artwork}} as a live image). The note renderer
 * fetches these outside PodNotes' network gate, so only a public http(s)
 * target without embedded credentials is emitted; anything else becomes "".
 *
 * Residual (same ceiling as the network gate, PR #290): a public HOSTNAME that
 * resolves via DNS to a private/loopback address still passes, because that can
 * only be caught by resolving DNS - which a synchronous template function, and
 * Obsidian's renderer fetch, cannot do. Literal private/loopback/link-local
 * targets and credentialed URLs, the cases fully decidable here, are blocked.
 */
function sanitizePortableResourceUrl(rawUrl: string): string {
	if (!rawUrl || !isFetchableUrl(rawUrl)) return "";
	const parsed = new URL(rawUrl);
	if (parsed.username || parsed.password) return "";
	return sanitizeUrlForTemplate(rawUrl);
}

export function replaceIllegalFileNameCharactersInString(string: string) {
	return (
		string
			// Strip characters that are illegal in file names on major platforms,
			// plus a few the plugin removes for clean paths/wikilinks. The square
			// brackets are included so a feed-controlled title cannot inject an
			// Obsidian [[wikilink]] when used as a link name (e.g. {{podcastlink}}
			// built from a feed <title>). Dots are intentionally preserved so titles
			// like "Episode 1.5" are not mangled into "Episode 15".
			.replace(/[\\,#%&{}/*<>$'":@\u2023|?[\]]/g, "")
			// Replace any control characters (newlines, tabs, carriage returns)
			// with spaces so they can never end up in a file name.
			// eslint-disable-next-line no-control-regex -- File names cannot contain control characters.
			.replace(/[\u0000-\u001f]/g, " ")
			// Collapse every run of whitespace into a single space.
			.replace(/\s+/g, " ")
			.trim()
			// Avoid leading/trailing dots, which create hidden files or "."/".."
			// segments and are rejected on Windows/Android.
			.replace(/^\.+/, "")
			.replace(/\.+$/, "")
			.trim()
	);
}

/**
 * Filename sanitizer used through PodNotes 2.16. Dots were stripped, so a title
 * like "Episode #001 ..." became "Episode 001". Note lookup still has to find
 * files created with that scheme.
 */
export function legacyReplaceIllegalFileNameCharactersInString(string: string) {
	return string
		.replace(/[\\,#%&{}/*<>$'":@\u2023|\\.?]/g, "")
		.replace(/\n/g, " ")
		.replace("  ", " ");
}
