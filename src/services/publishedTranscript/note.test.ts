import { describe, expect, test } from "vitest";
import { DEFAULT_SETTINGS } from "src/constants";
import { TranscriptTemplateEngine } from "src/TemplateEngine";
import type { Episode } from "src/types/Episode";
import { parseTranscriptNote } from "./note";
import { type NonEmpty, type TranscriptCue } from "./parse";
import { groupCues, renderTranscriptBody, timestampStyle } from "./render";

const episode: Episode = {
	title: "Pilot",
	streamUrl: "https://pod.example.com/1.mp3",
	url: "",
	description: "",
	content: "",
	podcastName: "Feed Podcast",
	feedUrl: "https://pod.example.com/feed.xml",
};
const BOLD = DEFAULT_SETTINGS.transcript.diarization.speakerTemplate;

const cues: NonEmpty<TranscriptCue> = [
	{ start: 0.48, end: 4.41, speaker: "Justin", text: "Hello there." },
	{ start: 4.41, end: 9, text: "Still Justin." },
	{ start: 70.16, end: 75, speaker: "Michael", text: "Hi!" },
	{ start: 3725.48, end: 3730, speaker: "Justin", text: "An hour in." },
];

/** A note as PodNotes saves it: the default template, with frontmatter a user added above. */
function savedNote(
	transcript: NonEmpty<TranscriptCue>,
	{
		timestamp = DEFAULT_SETTINGS.timestamp.template,
		speakerTemplate = BOLD,
		played = episode,
	} = {},
): string {
	const body = renderTranscriptBody(
		{ kind: "timed", cues: transcript },
		{ episode: played, speakerTemplate, timestamp: timestampStyle(timestamp) },
	);
	const note = TranscriptTemplateEngine(DEFAULT_SETTINGS.transcript.template, played, body);
	return `---\ntags: [podcast]\nreviewed: 12:34\n---\n${note}`;
}

/** The lines the note was written from: the writer's paragraphs, each at its first cue's start. */
function written(transcript: NonEmpty<TranscriptCue>, start = (seconds: number) => seconds) {
	return groupCues(transcript).map((line) => ({
		start: start(line.start),
		speaker: line.speaker,
		text: line.text,
	}));
}

const timedCues = (markdown: string, speakerTemplate = BOLD) => {
	const parsed = parseTranscriptNote(markdown, speakerTemplate);
	if (parsed?.kind !== "timed") throw new Error(`Expected timed, got ${parsed?.kind}`);
	return parsed.cues;
};

describe("parseTranscriptNote reads back the note PodNotes saved", () => {
	test("linked times, at the link's exact seconds, with speakers and without the template's header", () => {
		expect(timedCues(savedNote(cues))).toEqual(written(cues));
	});

	test("an mm:ss timestamp past an hour still plays from the link's exact time", () => {
		const note = savedNote(cues, { timestamp: "{{linktime:mm:ss}}" });
		expect(note).toContain("[02:05](obsidian://podnotes?");

		expect(timedCues(note).map(({ start }) => start)).toEqual([0.48, 70.16, 3725.48]);
	});

	test("plain times, to the second, when the timestamp template asks for {{time}}", () => {
		expect(timedCues(savedNote(cues, { timestamp: "{{time}} " }))).toEqual(
			written(cues, Math.floor),
		);
	});

	test("plain times for a private feed, whose links PodNotes leaves out", () => {
		const played = { ...episode, feedUrl: "https://pod.example.com/feed.xml?auth=SECRET" };
		const note = savedNote(cues, { played });
		expect(note).not.toContain("obsidian://");

		expect(timedCues(note)).toEqual(written(cues, Math.floor));
	});

	test("text the writer escaped reads as it was spoken", () => {
		const hostile: NonEmpty<TranscriptCue> = [
			{
				start: 1,
				speaker: "Dr. [Ana] #1",
				text: "Run `ls` <b>now</b> [[Home]] #tag 50% $5 ~x^y | a::b &lt; C:\\Users \\ done",
			},
		];

		expect(timedCues(savedNote(hostile))).toEqual(written(hostile));
	});

	test("a speaker template without {{speaker}}, and a label a changed template no longer matches", () => {
		const note = savedNote(cues, { speakerTemplate: " - " });
		expect(note).toContain("Justin:  - Hello there.");

		expect(timedCues(note, " - ")).toEqual(written(cues));
		expect(timedCues(note)[0]).toEqual({
			start: 0.48,
			speaker: undefined,
			text: "Justin: - Hello there. Still Justin.",
		});
	});
});

describe("parseTranscriptNote reads a note written by hand", () => {
	test("bracketed, bare and listed clocks, with mm:ss for two parts", () => {
		const note = [
			"# Notes",
			"Recorded at home.",
			"[00:12:34] Bracketed.",
			"- 12:34 Listed, minutes and seconds.",
			"* 1:02:03 Hours.",
			"0:05.5 A fraction",
			"carries on below its time.",
			"## Part two",
			"[12:35](https://example.com) A clock another link shows.",
		].join("\n");

		expect(timedCues(note)).toEqual([
			{ start: 754, speaker: undefined, text: "Bracketed." },
			{ start: 754, speaker: undefined, text: "Listed, minutes and seconds." },
			{ start: 3723, speaker: undefined, text: "Hours." },
			{ start: 5.5, speaker: undefined, text: "A fraction carries on below its time." },
			{ start: 755, speaker: undefined, text: "A clock another link shows." },
		]);
	});

	test("a clock must stand alone at the start of a line", () => {
		expect(parseTranscriptNote("12:34pm lunch\n\nA ratio of 3:45:00x.", BOLD)).toEqual({
			kind: "untimed",
			paragraphs: ["12:34pm lunch", "A ratio of 3:45:00x."],
		});
	});

	test("a note without times is its paragraphs, without frontmatter or headings", () => {
		const note = `---\ntitle: Pilot\n---\n# Pilot\n\nFirst \\#1 paragraph\nwraps.\n\n\\- Second.\n\n`;

		expect(parseTranscriptNote(note, BOLD)).toEqual({
			kind: "untimed",
			paragraphs: ["First #1 paragraph wraps.", "- Second."],
		});
	});

	test("a note with no text has no transcript", () => {
		expect(parseTranscriptNote("---\ntitle: Pilot\n---\n# Pilot\n\n", BOLD)).toBeUndefined();
		expect(
			parseTranscriptNote("[00:00:01](obsidian://podnotes?time=1) ", BOLD),
		).toBeUndefined();
	});
});
