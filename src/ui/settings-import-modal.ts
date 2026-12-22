import { App, Modal, Notice, Setting } from "obsidian";

export class SettingsImportModal extends Modal {
	constructor(app: App, private readonly onSubmit: (value: string) => void) {
		super(app);
	}

	onOpen(): void {
		this.contentEl.createEl("h2", { text: "Import Grafana Metrics settings" });
		this.contentEl.createEl("p", {
			text: "Paste exported settings JSON or choose a file. Obsidian secrets are not changed.",
		});
		const textarea = this.contentEl.createEl("textarea", {
			cls: "fd-settings-import",
			attr: { rows: "12", placeholder: "Paste settings JSON here" },
		});
		const fileInput = this.contentEl.createEl("input", {
			attr: { type: "file", accept: ".json,application/json" },
		});
		fileInput.addEventListener("change", () => {
			const file = fileInput.files?.[0];
			if (!file) return;
			void file.text().then((text) => {
				textarea.value = text;
			});
		});
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((button) =>
				button.setButtonText("Import").setCta().onClick(() => {
					const value = textarea.value.trim();
					if (!value) {
						new Notice("Paste settings JSON first.");
						return;
					}
					this.onSubmit(value);
					this.close();
				}),
			);
	}

	onClose(): void {
		this.contentEl.replaceChildren();
	}
}
