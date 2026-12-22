import { App, ColorComponent, DropdownComponent, Modal, requireApiVersion, Setting } from "obsidian";
import { normalizeMetricStyle, type MetricStyle, type MetricThreshold } from "../lib/metric-style";

const CATPPUCCIN_MOCHA_COLORS = [
	{ name: "Rosewater", value: "#f5e0dc" },
	{ name: "Flamingo", value: "#f2cdcd" },
	{ name: "Pink", value: "#f5c2e7" },
	{ name: "Mauve", value: "#cba6f7" },
	{ name: "Red", value: "#f38ba8" },
	{ name: "Maroon", value: "#eba0ac" },
	{ name: "Peach", value: "#fab387" },
	{ name: "Yellow", value: "#f9e2af" },
	{ name: "Green", value: "#a6e3a1" },
	{ name: "Teal", value: "#94e2d5" },
	{ name: "Sky", value: "#89dceb" },
	{ name: "Sapphire", value: "#74c7ec" },
	{ name: "Blue", value: "#89b4fa" },
	{ name: "Lavender", value: "#b4befe" },
	{ name: "Text", value: "#cdd6f4" },
	{ name: "Subtext 1", value: "#bac2de" },
	{ name: "Subtext 0", value: "#a6adc8" },
	{ name: "Overlay 2", value: "#9399b2" },
	{ name: "Overlay 1", value: "#7f849c" },
	{ name: "Overlay 0", value: "#6c7086" },
	{ name: "Surface 2", value: "#585b70" },
	{ name: "Surface 1", value: "#45475a" },
	{ name: "Surface 0", value: "#313244" },
	{ name: "Base", value: "#1e1e2e" },
	{ name: "Mantle", value: "#181825" },
	{ name: "Crust", value: "#11111b" },
] as const;

const DEFAULT_BACKGROUND_COLOR = "#45475a";
const CUSTOM_COLOR_VALUE = "__custom";

function isCatppuccinMochaColor(value: string): boolean {
	return CATPPUCCIN_MOCHA_COLORS.some((color) => color.value === value.toLocaleLowerCase());
}

export class MetricStyleModal extends Modal {
	private icon: string;
	private color: string;
	private thresholds: MetricThreshold[];

	constructor(
		app: App,
		private readonly propertyName: string,
		style: MetricStyle | undefined,
		private readonly onSubmit: (style: MetricStyle) => void,
	) {
		super(app);
		const initial = normalizeMetricStyle(style);
		this.icon = initial.icon;
		this.color = initial.color;
		this.thresholds = initial.thresholds.map((threshold) => ({ ...threshold }));
	}

	onOpen(): void {
		this.contentEl.classList.add("fd-metric-style-modal");
		this.render();
	}

	private render(): void {
		this.contentEl.replaceChildren();
		this.contentEl.createEl("h2", { text: `Style ${this.propertyName}` });

		new Setting(this.contentEl)
			.setName("Lucide icon")
			.setDesc("Leave empty to use the default icon for the property name.")
			.addText((text) => {
				text.setPlaceholder("cpu").setValue(this.icon).onChange((value) => {
					this.icon = value.trim();
				});
			});

		this.addColorSetting("Colour", "Default colour of the icon and value.", () => this.color, (value) => {
			this.color = value;
		});

		new Setting(this.contentEl)
			.setName("Thresholds")
			.setHeading()
			.setDesc("Add any number of limits. The colour of the highest reached limit is used.");

		this.thresholds.forEach((threshold, index) => {
			new Setting(this.contentEl)
				.setName(`Threshold ${index + 1}`)
				.addText((text) => {
					text.inputEl.type = "number";
					text.setPlaceholder("70")
						.setValue(String(threshold.at))
						.onChange((value) => {
							const parsed = Number(value);
							threshold.at = value.trim() && Number.isFinite(parsed) ? parsed : 0;
						});
				})
				.addButton((button) => {
					const base = button.setIcon("trash-2").setTooltip("Remove threshold");
					if (requireApiVersion("1.13.0")) base.setDestructive();
					else base.buttonEl.addClass("mod-warning");
					base.onClick(() => {
						this.thresholds.splice(index, 1);
						this.render();
					});
				});
			this.addColorSetting(
				`Threshold ${index + 1} colour`,
				"Colour applied at or above this limit.",
				() => threshold.color,
				(value) => {
					threshold.color = value;
				},
			);
		});

		new Setting(this.contentEl)
			.addButton((button) =>
				button
					.setButtonText("Add threshold")
					.setIcon("plus")
					.setCta()
					.onClick(() => {
						this.thresholds.push({ at: 0, color: "#f9e2af" });
						this.render();
					}),
			);

		new Setting(this.contentEl)
			.setClass("fd-config-modal-actions")
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((button) => button.setButtonText("Save").setCta().onClick(() => this.submit()));
	}

	private addColorSetting(
		name: string,
		description: string,
		getValue: () => string,
		setValue: (value: string) => void,
	): void {
		let dropdown: DropdownComponent | null = null;
		let picker: ColorComponent | null = null;
		const syncDropdown = () => {
			if (!dropdown) return;
			const value = getValue();
			dropdown.setValue(isCatppuccinMochaColor(value) ? value : CUSTOM_COLOR_VALUE);
		};
		const setting = new Setting(this.contentEl).setName(name).setDesc(description);
		setting.addDropdown((select) => {
			dropdown = select;
			for (const color of CATPPUCCIN_MOCHA_COLORS) {
				select.addOption(color.value, `Catppuccin Mocha - ${color.name}`);
			}
			select.addOption(CUSTOM_COLOR_VALUE, "Custom colour...");
			syncDropdown();
			select.onChange((value) => {
				if (value === CUSTOM_COLOR_VALUE) return;
				setValue(value);
				picker?.setValue(value);
			});
		});
		setting.addColorPicker((color) => {
			picker = color;
			color.setValue(getValue() || DEFAULT_BACKGROUND_COLOR).onChange((value) => {
				setValue(value);
				syncDropdown();
			});
		});
	}

	private submit(): void {
		const style = normalizeMetricStyle({
			icon: this.icon,
			color: this.color,
			thresholds: this.thresholds,
		});
		this.onSubmit(style);
		this.close();
	}

	onClose(): void {
		this.contentEl.replaceChildren();
	}
}
