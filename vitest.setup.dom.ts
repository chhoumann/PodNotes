import "@testing-library/jest-dom/vitest";

// Obsidian exposes an `activeDocument` global that resolves to the currently
// focused (possibly popped-out) document. In jsdom there is a single document,
// so point it at the test global for code that prefers it over the bare
// `document` for popout-window compatibility.
if (typeof (globalThis as { activeDocument?: unknown }).activeDocument === "undefined") {
	Object.defineProperty(globalThis, "activeDocument", {
		configurable: true,
		get: () => document,
	});
}

// Obsidian's `createFragment` builds in the main window's document.
if (typeof (globalThis as { createFragment?: unknown }).createFragment === "undefined") {
	(
		globalThis as {
			createFragment?: (build?: (fragment: DocumentFragment) => void) => DocumentFragment;
		}
	).createFragment = (build) => {
		const fragment = document.createDocumentFragment();
		build?.(fragment);
		return fragment;
	};
}

// Obsidian points `activeWindow` at the focused window. Tests that open a second
// window set it as Obsidian's focus listeners would.
if (typeof (globalThis as { activeWindow?: unknown }).activeWindow === "undefined") {
	(globalThis as { activeWindow?: Window }).activeWindow = window;
}

// Obsidian gives every node its window and lets an element follow a move to a
// popout. jsdom has one window and no popouts.
if (!("win" in Node.prototype)) {
	Object.defineProperty(Node.prototype, "win", {
		configurable: true,
		get(this: Node) {
			return this.ownerDocument?.defaultView ?? window;
		},
	});
}

if (!("doc" in Node.prototype)) {
	Object.defineProperty(Node.prototype, "doc", {
		configurable: true,
		get(this: Node) {
			return this.ownerDocument ?? document;
		},
	});
}

if (!("onWindowMigrated" in HTMLElement.prototype)) {
	(HTMLElement.prototype as unknown as { onWindowMigrated: () => () => void }).onWindowMigrated =
		() => () => {};
}

// jsdom has no layout, so nothing resizes. tests/mocks/resizeObserver.ts reports widths.
if (!("ResizeObserver" in window)) {
	(window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}

// jsdom has no `inert`. Browsers reflect it to the attribute.
if (!("inert" in HTMLElement.prototype)) {
	Object.defineProperty(HTMLElement.prototype, "inert", {
		configurable: true,
		get(this: HTMLElement) {
			return this.hasAttribute("inert");
		},
		set(this: HTMLElement, inert: boolean) {
			this.toggleAttribute("inert", inert);
		},
	});
}

if (!Element.prototype.scrollIntoView) {
	Element.prototype.scrollIntoView = () => {};
}

if (!(Element.prototype as unknown as { instanceOf?: unknown }).instanceOf) {
	(
		Element.prototype as unknown as {
			instanceOf: (constructor: typeof Element) => boolean;
		}
	).instanceOf = function (this: Element, constructor: typeof Element): boolean {
		const localConstructor = this.ownerDocument.defaultView?.[
			constructor.name as keyof Window
		] as unknown;
		const elementConstructor =
			typeof localConstructor === "function" ? localConstructor : constructor;
		return this instanceof elementConstructor;
	};
}

if (
	!(HTMLElement.prototype as unknown as { setAttr?: (name: string, value: string) => void })
		.setAttr
) {
	(
		HTMLElement.prototype as unknown as { setAttr: (name: string, value: string) => void }
	).setAttr = function (this: HTMLElement, name: string, value: string) {
		this.setAttribute(name, value);
	};
}

if (!(HTMLElement.prototype as unknown as { setText?: (text: string) => void }).setText) {
	(HTMLElement.prototype as unknown as { setText: (text: string) => void }).setText = function (
		this: HTMLElement,
		text: string,
	) {
		this.textContent = text;
	};
}

type ObsidianDomContainer = HTMLElement | DocumentFragment;
type CreateElOptions = { text?: string; cls?: string };

function installCreateEl(proto: object): void {
	const helpers = proto as {
		createEl?: (tag: keyof HTMLElementTagNameMap, options?: CreateElOptions) => HTMLElement;
		createDiv?: (options?: CreateElOptions) => HTMLDivElement;
		createSpan?: (options?: CreateElOptions) => HTMLSpanElement;
	};

	if (!helpers.createEl) {
		helpers.createEl = function (
			this: ObsidianDomContainer,
			tag: keyof HTMLElementTagNameMap,
			options: CreateElOptions = {},
		) {
			const el = document.createElement(tag);
			if (options.text !== undefined) el.textContent = options.text;
			if (options.cls) el.className = options.cls;
			this.appendChild(el);
			return el;
		};
	}

	if (!helpers.createDiv) {
		helpers.createDiv = function (this: ObsidianDomContainer, options: CreateElOptions = {}) {
			const createEl = (
				this as ObsidianDomContainer & {
					createEl: (
						tag: keyof HTMLElementTagNameMap,
						options?: CreateElOptions,
					) => HTMLElement;
				}
			).createEl;
			return createEl.call(this, "div", options) as HTMLDivElement;
		};
	}

	if (!helpers.createSpan) {
		helpers.createSpan = function (this: ObsidianDomContainer, options: CreateElOptions = {}) {
			const createEl = (
				this as ObsidianDomContainer & {
					createEl: (
						tag: keyof HTMLElementTagNameMap,
						options?: CreateElOptions,
					) => HTMLElement;
				}
			).createEl;
			return createEl.call(this, "span", options) as HTMLSpanElement;
		};
	}
}

installCreateEl(HTMLElement.prototype);
installCreateEl(DocumentFragment.prototype);

if (!(globalThis as unknown as { createEl?: unknown }).createEl) {
	(
		globalThis as unknown as {
			createEl: (tag: keyof HTMLElementTagNameMap, options?: CreateElOptions) => HTMLElement;
		}
	).createEl = (tag: keyof HTMLElementTagNameMap, options: CreateElOptions = {}) => {
		const el = document.createElement(tag);
		if (options.text !== undefined) el.textContent = options.text;
		if (options.cls) el.className = options.cls;
		return el;
	};
}

if (!(HTMLElement.prototype as unknown as { empty?: () => void }).empty) {
	(HTMLElement.prototype as unknown as { empty: () => void }).empty = function (
		this: HTMLElement,
	) {
		while (this.firstChild) {
			this.removeChild(this.firstChild);
		}
	};
}

if (!(HTMLElement.prototype as unknown as { toggle?: unknown }).toggle) {
	(HTMLElement.prototype as unknown as { toggle: (show: boolean) => void }).toggle = function (
		this: HTMLElement,
		show: boolean,
	) {
		this.style.display = show ? "" : "none";
	};
}

// jsdom loads no media, so an element given an object URL would never fire
// `loadedmetadata`. Fire it, with jsdom's `duration` of NaN: the length is unknown
// unless a test stubs `duration`.
const mediaSrc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");
Object.defineProperty(HTMLMediaElement.prototype, "src", {
	...mediaSrc,
	set(this: HTMLMediaElement, value: string) {
		mediaSrc?.set?.call(this, value);
		if (value.startsWith("blob:")) {
			queueMicrotask(() => this.dispatchEvent(new Event("loadedmetadata")));
		}
	},
});
