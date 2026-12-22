import { App, Notice, PluginSettingTab, type SettingDefinitionItem } from "obsidian";
import type GrafanaMetricsPlugin from "../main";
import { DEFAULT_SKILLS_PATH, normalizeSkillsPath } from "../lib/skills";
import { DEFAULT_MONITOR_REFRESH, normalizeFolderOverrides } from "../settings";
import { SettingsImportModal } from "./settings-import-modal";

export class GrafanaMetricsSettingTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: GrafanaMetricsPlugin) {
		super(app, plugin);
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				name: "Refresh interval",
				desc: "How often live metric properties refresh, in seconds. Minimum 5 seconds.",
				aliases: ["interval", "update", "poll"],
				control: {
					type: "number",
					key: "refreshInterval",
					placeholder: String(DEFAULT_MONITOR_REFRESH),
					min: 5,
					validate: (value) =>
						Number.isFinite(value) && value >= 5 ? undefined : "Use a number of seconds, 5 or more.",
				},
			},
			{
				name: "Grafana URL",
				desc: "Base URL of your Grafana instance, for example https://grafana.example.com.",
				aliases: ["url", "address", "endpoint"],
				control: {
					type: "text",
					key: "grafanaUrl",
					placeholder: "https://grafana.example.com",
				},
			},
			{
				name: "Grafana token",
				desc: "Service account token. Select the secret that holds it; the token itself stays in Obsidian's secret storage.",
				aliases: ["token", "secret", "api key", "credential"],
				control: {
					type: "secret",
					key: "grafanaToken",
				},
			},
			{
				name: "Grafana dashboard URL",
				desc: "Optional. Metric chips open this URL instead of Grafana Explore.",
				aliases: ["dashboard", "link", "explore"],
				control: { type: "text", key: "grafanaDashboardUrl" },
			},
			{
				name: "Link metric chips to Grafana",
				desc: "Open Explore or the dashboard URL when a metric chip is clicked.",
				control: { type: "toggle", key: "linkToGrafana" },
			},
			{
				name: "Show Grafana alert state",
				desc: "Look up matching Grafana alert rules and mark firing or pending metrics.",
				control: { type: "toggle", key: "showAlertState" },
			},
			{
				name: "Install agent skills",
				desc: "Copy the plugin's built-in skills into this vault so AI agents can write metric properties and pull Prometheus values.",
				aliases: ["skill", "agents", "ai"],
				control: { type: "toggle", key: "skillsEnabled" },
			},
			{
				name: "Skills folder",
				desc: `Vault folder that receives the skills. Defaults to ${DEFAULT_SKILLS_PATH}.`,
				aliases: ["skill path", "agents folder"],
				control: {
					type: "text",
					key: "skillsPath",
					placeholder: DEFAULT_SKILLS_PATH,
				},
			},
			{
				name: "Share Grafana credentials with agents",
				desc: "Write GRAFANA_URL and GRAFANA_TOKEN to grafana.env in the skills folder so agents can query Grafana without asking. The token is stored in plain text, so only enable this for a vault you trust and never commit that file.",
				aliases: ["token", "env", "agent credentials"],
				control: { type: "toggle", key: "shareCredentials" },
			},
			{
				name: "Folder overrides",
				desc: "JSON object keyed by folder path, for example {\"Projects/Homelab\": {\"datasource\": \"prometheus-prod\", \"refreshInterval\": 15}}.",
				control: {
					type: "textarea",
					key: "folderOverrides",
					placeholder: "{}",
				},
			},
			{
				name: "Test connection",
				desc: "Check the Grafana URL, token secret, and Prometheus data source discovery.",
				action: () => {
					void this.plugin.testConnection();
				},
			},
			{
				name: "Refresh all metrics",
				desc: "Clear cached values and refresh every visible live metric property.",
				action: () => {
					this.plugin.refreshAllMetrics();
					new Notice("Live metrics refreshed.");
				},
			},
			{
				name: "Export settings",
				desc: "Download plugin settings as JSON. Secret values are never included.",
				action: () => this.plugin.exportSettings(),
			},
			{
				name: "Import settings",
				desc: "Replace plugin settings from exported JSON. Obsidian secrets are not changed.",
				action: () => {
					new SettingsImportModal(this.app, (value) => {
						void this.plugin.importSettings(value).catch((error: unknown) => {
							new Notice(error instanceof Error ? error.message : "Could not import settings");
						});
					}).open();
				},
			},
			{
				name: "Reset settings",
				desc: "Restore plugin defaults. Secrets in Obsidian's keychain are kept.",
				action: () => {
					if (!window.confirm("Reset all Grafana Metrics settings? Obsidian secrets will be kept.")) return;
					void this.plugin.resetSettings();
				},
			},
		];
	}

	getControlValue(key: string): unknown {
		if (key === "refreshInterval") return this.plugin.settings.monitor.refreshInterval;
		if (key === "grafanaUrl") return this.plugin.settings.monitor.grafanaUrl;
		if (key === "grafanaToken") return this.plugin.settings.monitor.tokenSecretId;
		if (key === "grafanaDashboardUrl") return this.plugin.settings.monitor.grafanaDashboardUrl;
		if (key === "linkToGrafana") return this.plugin.settings.monitor.linkToGrafana;
		if (key === "showAlertState") return this.plugin.settings.monitor.showAlertState;
		if (key === "skillsEnabled") return this.plugin.settings.skills.enabled;
		if (key === "skillsPath") return this.plugin.settings.skills.path;
		if (key === "shareCredentials") return this.plugin.settings.skills.shareCredentials;
		if (key === "folderOverrides") return JSON.stringify(this.plugin.settings.folderOverrides, null, 2);
		return undefined;
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		let previousSkillsPath = "";
		if (key === "refreshInterval") {
			const seconds = Number(value);
			if (!Number.isFinite(seconds) || seconds < 5) return;
			this.plugin.settings.monitor.refreshInterval = seconds;
		} else if (key === "grafanaUrl") {
			this.plugin.settings.monitor.grafanaUrl = String(value).trim();
		} else if (key === "grafanaToken") {
			this.plugin.settings.monitor.tokenSecretId =
				typeof value === "string" ? value.trim() : "";
		} else if (key === "grafanaDashboardUrl") {
			this.plugin.settings.monitor.grafanaDashboardUrl = String(value).trim();
		} else if (key === "linkToGrafana") {
			this.plugin.settings.monitor.linkToGrafana = value === true;
		} else if (key === "showAlertState") {
			this.plugin.settings.monitor.showAlertState = value === true;
		} else if (key === "skillsEnabled") {
			this.plugin.settings.skills.enabled = value === true;
		} else if (key === "skillsPath") {
			const next = normalizeSkillsPath(String(value));
			if (next !== this.plugin.settings.skills.path) {
				previousSkillsPath = this.plugin.settings.skills.path;
			}
			this.plugin.settings.skills.path = next;
		} else if (key === "shareCredentials") {
			this.plugin.settings.skills.shareCredentials = value === true;
		} else if (key === "folderOverrides") {
			try {
				this.plugin.settings.folderOverrides = normalizeFolderOverrides(JSON.parse(String(value)));
			} catch {
				new Notice("Folder overrides must be valid JSON.");
				return;
			}
		} else {
			return;
		}
		await this.plugin.saveSettings();
		if (previousSkillsPath && this.plugin.settings.skills.enabled) {
			await this.plugin.removeSkills(previousSkillsPath);
		}
	}
}
