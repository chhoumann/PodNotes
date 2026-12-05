/** A group takes no more cues once it spans `hard` seconds, or `soft` seconds and ends a sentence. */
export interface GroupLimits {
	readonly soft: number;
	readonly hard: number;
}

export const TRANSCRIPT_PARAGRAPH_LENGTHS = {
	default: "Default (~30-60s)",
	short: "Short (~8-20s)",
	sentences: "Sentences (~5-30s)",
	"per-segment": "Per segment",
} as const;

export type TranscriptParagraphLength = keyof typeof TRANSCRIPT_PARAGRAPH_LENGTHS;

/** Grouping limits for each saved-transcript preset, or null for one paragraph per cue. */
export const TRANSCRIPT_PARAGRAPH_LIMITS: Readonly<
	Record<TranscriptParagraphLength, GroupLimits | null>
> = {
	default: { soft: 30, hard: 60 },
	short: { soft: 8, hard: 20 },
	sentences: { soft: 5, hard: 30 },
	"per-segment": null,
};
