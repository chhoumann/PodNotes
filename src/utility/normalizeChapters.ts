import type { Chapter } from "src/types/Chapter";

export function normalizeChapters(chapters: readonly unknown[]): Chapter[] {
	return chapters
		.filter(isVisibleChapter)
		.map((chapter) => ({
			...chapter,
			title: chapter.title ?? "",
		}))
		.sort((a, b) => a.startTime - b.startTime);
}

function isVisibleChapter(
	chapter: unknown,
): chapter is Omit<Chapter, "title"> & { title?: string } {
	if (!chapter || typeof chapter !== "object") {
		return false;
	}

	const candidate = chapter as Partial<Chapter>;
	return (
		candidate.toc !== false &&
		(candidate.title === undefined || typeof candidate.title === "string") &&
		Number.isFinite(candidate.startTime)
	);
}
