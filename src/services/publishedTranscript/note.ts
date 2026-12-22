import { DEFAULT_SETTINGS } from "src/constants";
import {
	collapseWhitespace,
	type ParsedTranscript,
	parseClock,
	timed,
	type TranscriptCue,
	untimed,
} from "./parse";
import { formatSpeakerLabel } from "./render";

const FRONTMATTER = /^---\n[\s\S]*?\n---(?:\n|$)/;
const HEADING = /^#{1,6}(?:\s|$)/;
const LIST_MARKER = /^\s*[-*+]\s+/;
const LINK = /^\[([^\]]*)\]\(([^)\s]*)\)/;
const BARE_CLOCK = /^\[?(\d+(?::\d+){1,2}(?:[.,]\d+)?)\]?(?=\s|$)/;
/** CommonMark lets a backslash escape only ASCII punctuation, so `C:\Users` keeps its backslash. */
const ESCAPE = /\\([!-/:-@[-`{-~])/g;

/**
 * The transcript in a saved transcript note, or undefined when the note holds no text. A line
 * that starts with a time starts a timed line, and the lines before the first one, such as the
 * template's title and date, are left out. A time is the seconds of the obsidian://podnotes
 * link a timestamp links to, because the format the link shows can leave out the hours, or else
 * a clock such as `12:34`, `1:02:03` or `[00:12:34]`. A note without one is untimed paragraphs.
 */
export function parseTranscriptNote(
	markdown: string,
	speakerTemplate: string,
): ParsedTranscript | undefined {
	const body = markdown
		.replace(/^\uFEFF/, "")
		.replace(/\r\n?/g, "\n")
		.replace(FRONTMATTER, "");
	const lines = body.split("\n").filter((line) => !HEADING.test(line));
	const speakerOf = speakerReader(speakerTemplate);
	const cues: TranscriptCue[] = [];
	for (const line of lines) {
		const time = timeOf(line);
		const last = cues[cues.length - 1];
		if (time) {
			const { speaker, text } = speakerOf(time.rest.trimStart());
			cues.push({ start: time.start, speaker, text: unescape(text) });
		} else if (last) {
			cues[cues.length - 1] = { ...last, text: `${last.text} ${unescape(line)}` };
		}
	}
	if (cues.length > 0) {
		return timed(
			cues
				.map((cue) => ({ ...cue, text: collapseWhitespace(cue.text) }))
				.filter((cue) => cue.text),
		);
	}
	return untimed(
		lines
			.join("\n")
			.split(/\n[ \t]*\n/)
			.map((paragraph) => collapseWhitespace(unescape(paragraph)))
			.filter(Boolean),
	);
}

function timeOf(line: string): { start: number; rest: string } | undefined {
	const stamp = line.replace(LIST_MARKER, "");
	const link = LINK.exec(stamp);
	if (link) {
		const start = linkedTime(link[2]) ?? parseClock(link[1]);
		return start === undefined ? undefined : { start, rest: stamp.slice(link[0].length) };
	}
	const clock = BARE_CLOCK.exec(stamp);
	const start = clock ? parseClock(clock[1]) : undefined;
	return clock && start !== undefined ? { start, rest: stamp.slice(clock[0].length) } : undefined;
}

function linkedTime(url: string): number | undefined {
	if (!url.startsWith("obsidian://podnotes?")) return undefined;
	const time = new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("time");
	const seconds = time?.trim() ? Number(time) : NaN;
	return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

/**
 * Reads the label PodNotes writes with the speaker template, which formatSpeakerLabel builds,
 * so a note saved with another template keeps its label as text.
 */
function speakerReader(template: string): (text: string) => { speaker?: string; text: string } {
	const marker = "\u0000";
	const [before = "", after = ""] = formatSpeakerLabel(
		template || DEFAULT_SETTINGS.transcript.diarization.speakerTemplate,
		marker,
	).split(marker);
	const end = after.trimEnd();
	if (!end) return (text) => ({ text });
	const label = new RegExp(`^${escapeRegExp(before.trimStart())}(.+?)${escapeRegExp(end)}\\s*`);
	return (text) => {
		const found = label.exec(text);
		const speaker = found && collapseWhitespace(unescape(found[1]));
		return speaker ? { speaker, text: text.slice(found[0].length) } : { text };
	};
}

function unescape(text: string): string {
	return text.replace(ESCAPE, "$1");
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
