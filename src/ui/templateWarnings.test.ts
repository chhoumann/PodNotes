import * as obsidian from "obsidian";
import { afterEach, expect, test, vi } from "vitest";
import { showTemplateWarnings } from "./templateWarnings";

afterEach(() => {
	vi.restoreAllMocks();
});

test("shows each warning once, across every template the action rendered", () => {
	const notice = vi.spyOn(obsidian, "Notice");

	showTemplateWarnings(
		{ text: "", warnings: ["Tag titel is invalid.", "Tag titel is invalid."] },
		{ text: "", warnings: ["Tag titel is invalid.", "Tag xyzzy is invalid."] },
	);

	expect(notice.mock.calls).toEqual([["Tag titel is invalid."], ["Tag xyzzy is invalid."]]);
});
