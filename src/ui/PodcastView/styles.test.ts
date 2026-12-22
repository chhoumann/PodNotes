// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import postcss, { type AtRule, type Node } from "postcss";
import { compile } from "svelte/compiler";
import { describe, expect, test } from "vitest";
import { componentCss, styled } from "../../../tests/mocks/componentCss";

const REDUCE = "(prefers-reduced-motion: reduce)";
const UI = path.resolve(import.meta.dirname, "..");

/**
 * Obsidian's theme variables that the tested declarations read. jsdom substitutes var() as a
 * browser does, so a declaration whose variable is undefined falls back to its initial value.
 */
const theme = {
	"--interactive-accent": "rgb(124, 58, 237)",
	"--background-modifier-hover": "rgba(0, 0, 0, 0.075)",
	"--background-modifier-border": "rgb(224, 224, 224)",
	"--shadow-s": "rgba(0, 0, 0, 0.1) 0px 1px 2px",
	"--size-4-1": "4px",
	"--size-4-2": "8px",
	"--size-4-5": "20px",
};
const THEME = `body { ${Object.entries(theme)
	.map(([name, value]) => `${name}: ${value};`)
	.join(" ")} }`;

/** `html` in the view, with `{}` standing for the component's own scoping class. */
const inView = (component: string, html: string) =>
	`<div class="podcast-view pn-PodcastView">${html.replaceAll("{}", `pn-${component}`)}</div>`;

describe("reduced motion", () => {
	test.each([
		[
			"the play button",
			"Deck",
			'<div class="pn-deck {}"><button class="pn-play"></button></div>',
			".pn-play",
			["transform 0.12s", "none"],
		],
		[
			"a podcast card",
			"LibraryPage",
			'<div class="pn-grid {}"><button class="pn-gridcard"></button></div>',
			".pn-gridcard",
			["transform 0.12s", "none"],
		],
		[
			"a playing row's bars",
			"EpisodeRow",
			'<div class="pn-ep {}"><span class="pn-eq"><i></i></span></div>',
			".pn-eq i",
			["all", "1s ease-in-out -0.8s infinite pn-eq"],
		],
	])(
		"%s stops moving when the user prefers reduced motion",
		(_name, component, html, selector, moving) => {
			const motion = (media: string[]) => {
				const css = componentCss(["PodcastView", component], { media });
				const { transition, animation } = getComputedStyle(
					styled(css, inView(component, html), selector),
				);
				return [transition, animation];
			};

			expect([motion([]), motion([REDUCE])]).toEqual([moving, ["none", "none"]]);
		},
	);
});

describe("focus ring", () => {
	test("draws the video's play button ring inside the frame that clips it, and others outside", () => {
		const css = componentCss(["PodcastView", "Player"], { states: ["focus-visible"] });
		styled(
			THEME + css,
			inView(
				"Player",
				'<section class="pn-player {}"><div class="pn-video"><button class="pn-vplay focus-visible"></button></div><button class="pn-iconbtn focus-visible"></button></section>',
			),
			".pn-vplay",
		);
		const ring = (selector: string) => {
			const { outline, outlineOffset } = getComputedStyle(document.querySelector(selector)!);
			return [outline, outlineOffset];
		};

		expect([ring(".pn-vplay"), ring(".pn-iconbtn")]).toEqual([
			[`2px solid ${theme["--interactive-accent"]}`, "-2px"],
			[`2px solid ${theme["--interactive-accent"]}`, "1px"],
		]);
	});
});

describe("hover", () => {
	const HOVER = "(hover: hover)";

	test("only a device that can hover lights up anything in the view", () => {
		const unguarded: string[] = [];
		for (const file of readdirSync(UI, { recursive: true, encoding: "utf8" })) {
			if (!file.endsWith(".svelte")) continue;
			const { css } = compile(readFileSync(path.join(UI, file), "utf8"), { css: "external" });
			postcss.parse(css?.code ?? "").walkRules((rule) => {
				let guarded = false;
				for (let at: Node | undefined = rule.parent; at; at = at.parent)
					if (at.type === "atrule" && (at as AtRule).params === HOVER) guarded = true;
				if (rule.selector.includes(":hover") && !guarded)
					unguarded.push(`${file} ${rule.selector}`);
			});
		}

		expect(unguarded).toEqual([]);
	});

	// % in each markup is where a hovered element takes the `hover` class.
	test.each([
		[
			"Back",
			"PodcastView",
			'<button class="pn-back%"></button>',
			".pn-back",
			"rgba(0, 0, 0, 0)",
		],
		["a row", "EpisodeRow", '<div class="pn-ep {}%"></div>', ".pn-ep", "rgba(0, 0, 0, 0)"],
		[
			"the skip button",
			"Deck",
			'<div class="pn-deck {}"><button class="pn-bare pn-skip%"></button></div>',
			".pn-skip",
			"rgba(0, 0, 0, 0)",
		],
		[
			"the panel switch that is on",
			"Player",
			'<section class="pn-player {}"><button class="pn-bare pn-sw%" aria-pressed="true"></button></section>',
			".pn-sw",
			theme["--background-modifier-border"],
		],
	])(
		"%s keeps its resting background after a tap",
		(_name, component, html, selector, resting) => {
			const background = (hovered: boolean, media: string[] = []) => {
				const css = componentCss(["PodcastView", component], { media, states: ["hover"] });
				const markup = inView(component, html.replace("%", hovered ? " hover" : ""));
				return getComputedStyle(styled(THEME + css, markup, selector)).backgroundColor;
			};

			expect([background(false), background(true), background(true, [HOVER])]).toEqual([
				resting,
				resting,
				theme["--background-modifier-hover"],
			]);
		},
	);
});

describe("the transcript's note button", () => {
	test("in a narrow panel's head, clips its label out of sight but keeps it as its name, and shows it in an empty panel", () => {
		const css = componentCss(["PodcastView", "TranscriptPanel"], {
			media: ["(width < 340px)"],
		});
		const button =
			'<button class="pn-btn pn-tx-save"><span></span><span>Open note</span></button>';
		styled(
			css,
			`<div class="podcast-view pn-PodcastView"><div class="pn-tx pn-TranscriptPanel"><div class="pn-panel-head">${button}</div><div class="pn-panel-empty">${button}</div></div></div>`,
			".pn-tx",
		);
		const label = (place: string) => {
			const { display, visibility, position, clipPath } = getComputedStyle(
				document.querySelector(`.${place} .pn-tx-save span:last-child`)!,
			);
			return { display, visibility, position, clipPath };
		};

		expect([label("pn-panel-head"), label("pn-panel-empty")]).toEqual([
			{
				display: "block",
				visibility: "visible",
				position: "absolute",
				clipPath: "inset(50%)",
			},
			{ display: "inline", visibility: "visible", position: "static", clipPath: "none" },
		]);
	});
});

describe("on a tablet", () => {
	test("the rail's add button keeps its own padding over Obsidian's for every button", () => {
		const obsidian =
			".is-tablet button:not(.clickable-icon) { padding: var(--size-4-1) var(--size-4-5); }";
		const css = THEME + obsidian + componentCss(["PodcastView", "Rail"]);
		const { padding } = getComputedStyle(
			styled(
				css,
				`<div class="is-tablet">${inView("Rail", '<nav class="pn-rail {}"><button class="pn-railsearch"></button></nav>')}</div>`,
				".pn-railsearch",
			),
		);

		expect(padding).toBe("0px 8px");
	});
});

describe("the player's stage", () => {
	test("dresses its own artwork, not the covers of a panel's rows shown in it", () => {
		const css = THEME + componentCss(["PodcastView", "Player", "EpisodeRow"]);
		const tile = (id: string) => `<span id="${id}" class="pn-cover pn-filetile"></span>`;
		styled(
			css,
			`<div class="podcast-view pn-PodcastView"><section class="pn-player pn-Player"><div class="pn-stage">${tile("art")}<div class="pn-panel"><div class="pn-ep pn-EpisodeRow"><button class="pn-ep-main">${tile("row")}</button></div></div></div></section></div>`,
			"#art",
		);
		const look = (id: string) => {
			const style = getComputedStyle(document.getElementById(id)!);
			return { shadow: style.boxShadow, icon: style.getPropertyValue("--icon-size") };
		};

		expect([look("art"), look("row")]).toEqual([
			{ shadow: theme["--shadow-s"], icon: "25cqw" },
			{ shadow: expect.not.stringContaining(theme["--shadow-s"]), icon: "18px" },
		]);
	});
});

describe("the artwork as a button", () => {
	test.each(["", "is-tablet", "is-phone"])("looks as it does without one (%s)", (device) => {
		const obsidian =
			"button { display: inline-flex; height: 30px; padding: 4px 12px; white-space: nowrap; } .is-tablet button:not(.clickable-icon) { padding: 4px 20px; }";
		const css = THEME + obsidian + componentCss(["PodcastView", "Player", "Cover"]);
		const cover = (id: string) => `<span id="${id}" class="pn-cover is-text pn-Cover"></span>`;
		styled(
			css,
			`<div class="${device}"><div class="podcast-view pn-PodcastView"><section class="pn-player pn-Player"><div class="pn-stage">${cover("plain")}<button class="pn-bare pn-art">${cover("pressed")}</button></div></section></div></div>`,
			"#plain",
		);
		const look = (id: string) => {
			const { width, borderRadius, boxShadow, whiteSpace } = getComputedStyle(
				document.getElementById(id)!,
			);
			return { width, borderRadius, boxShadow, whiteSpace };
		};
		const { padding, height } = getComputedStyle(document.querySelector(".pn-art")!);

		expect(look("pressed")).toEqual(look("plain"));
		expect(look("pressed").boxShadow).toBe(theme["--shadow-s"]);
		expect({ padding, height }).toEqual({ padding: "0px", height: "auto" });
	});
});

describe("a disabled control", () => {
	test("shows at Obsidian's 0.4 for a disabled icon, dimmed once, hovered or not; the scrubber at its own 0.5", () => {
		const obsidian = 'button[disabled], button[aria-disabled="true"] { opacity: 0.7; }';
		const css =
			obsidian +
			componentCss(["PodcastView", "Player", "EpisodeRow", "Scrubber"], {
				media: ["(hover: hover)"],
				states: ["hover"],
			});
		styled(
			css,
			`<div class="podcast-view pn-PodcastView">
				<button id="icon" class="pn-iconbtn hover" disabled></button>
				<button id="pressed" class="pn-iconbtn" aria-pressed="true" disabled></button>
				<button id="cta" class="pn-btn mod-cta hover" disabled></button>
				<section class="pn-player pn-Player"><button id="switch" class="pn-sw hover" aria-pressed="true" disabled></button></section>
				<div class="pn-ep pn-EpisodeRow hover"><button id="row" class="pn-bare pn-ep-main" aria-disabled="true"><span id="cover" class="pn-cover"></span></button></div>
				<div id="scrub" class="pn-scrub pn-Scrubber" aria-disabled="true"></div>
			</div>`,
			"#icon",
		);
		const shown = (id: string) => {
			let opacity = 1;
			for (let at: Element | null = document.getElementById(id); at; at = at.parentElement)
				opacity *= parseFloat(getComputedStyle(at).opacity) || 1;
			return Math.round(opacity * 100) / 100;
		};

		expect(["icon", "pressed", "cta", "switch", "row", "cover", "scrub"].map(shown)).toEqual([
			0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.5,
		]);
	});
});

describe("the search field", () => {
	test.each([
		["on a desktop", "", ""],
		["on a phone", "is-phone", ""],
		["on a phone's first run", "is-phone", "is-large"],
	])("%s, ends its text where the clear button starts", (_name, device, size) => {
		const css = componentCss(["PodcastView", "SearchField"]);
		styled(
			css,
			`<div class="${device}"><div class="podcast-view pn-PodcastView"><div class="pn-search pn-SearchField ${size}"><input class="pn-input"><button class="pn-iconbtn pn-clear"></button></div></div></div>`,
			".pn-input",
		);
		const { paddingRight } = getComputedStyle(document.querySelector(".pn-input")!);
		const { right, width } = getComputedStyle(document.querySelector(".pn-clear")!);

		expect(parseFloat(paddingRight)).toBeGreaterThanOrEqual(
			parseFloat(right) + parseFloat(width),
		);
	});

	test("keeps the first-run large search container fixed in height instead of flexing to fill the page", () => {
		const css = componentCss(["PodcastView", "SearchField"]);
		const container = styled(
			css,
			`<div class="is-phone"><div class="podcast-view pn-PodcastView"><div class="pn-search pn-SearchField is-large"><span class="pn-search-icon"></span><input class="pn-input"></div></div></div>`,
			".pn-search.is-large",
		);
		const { flexGrow, flexShrink, flexBasis } = getComputedStyle(container);

		expect([flexGrow, flexShrink, flexBasis]).toEqual(["0", "0", "auto"]);
	});
});
