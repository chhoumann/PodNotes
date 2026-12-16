import { type App, ConfirmationModal } from "obsidian";

export function confirmDestructive(
	app: App,
	title: string,
	message: string,
	action: string,
	cancel = "Cancel",
): Promise<boolean> {
	return new Promise((resolve) => {
		const modal = new ConfirmationModal(app).setTitle(title);
		modal.contentEl.createEl("p", { text: message });
		modal.addButton((button) => button.setButtonText(cancel).setCancel().setInitialFocus());
		modal.addButton((button) =>
			button
				.setButtonText(action)
				.setDestructive()
				.onClick(() => resolve(true)),
		);
		modal.onClose = () => resolve(false);
		modal.open();
	});
}
