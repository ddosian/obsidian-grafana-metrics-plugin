import { DATASOURCE_PATTERN } from "./lib/metric-query";
import type { MetricStyle } from "./lib/metric-style";
import { DEFAULT_SKILLS_PATH, normalizeSkillsPath } from "./lib/skills";

export interface SystemMonitorSettings {
	refreshInterval: number;
	grafanaUrl: string;
	tokenSecretId: string;
	linkToGrafana: boolean;
	grafanaDashboardUrl: string;
	showAlertState: boolean;
}

export interface FolderOverride {
	datasource?: string;
	refreshInterval?: number;
}

export interface SkillSettings {
	enabled: boolean;
	path: string;
	shareCredentials: boolean;
}

export interface GrafanaMetricsSettings {
	monitor: SystemMonitorSettings;
	skills: SkillSettings;
	metricStyles: Record<string, MetricStyle>;
	folderOverrides: Record<string, FolderOverride>;
}

export const DEFAULT_MONITOR_REFRESH = 30;

export function defaultMonitorSettings(): SystemMonitorSettings {
	return {
		refreshInterval: DEFAULT_MONITOR_REFRESH,
		grafanaUrl: "",
		tokenSecretId: "",
		linkToGrafana: true,
		grafanaDashboardUrl: "",
		showAlertState: false,
	};
}

export function normalizeMonitorSettings(
	raw: Partial<SystemMonitorSettings> | undefined,
): SystemMonitorSettings {
	const interval = Number(raw?.refreshInterval);
	return {
		refreshInterval:
			Number.isFinite(interval) && interval >= 5 ? interval : DEFAULT_MONITOR_REFRESH,
		grafanaUrl: typeof raw?.grafanaUrl === "string" ? raw.grafanaUrl.trim() : "",
		tokenSecretId: typeof raw?.tokenSecretId === "string" ? raw.tokenSecretId.trim() : "",
		linkToGrafana: raw?.linkToGrafana !== false,
		grafanaDashboardUrl:
			typeof raw?.grafanaDashboardUrl === "string" ? raw.grafanaDashboardUrl.trim() : "",
		showAlertState: raw?.showAlertState === true,
	};
}

export function defaultSkillSettings(): SkillSettings {
	return { enabled: false, path: DEFAULT_SKILLS_PATH, shareCredentials: false };
}

export function normalizeSkillSettings(
	raw: Partial<SkillSettings> | undefined,
): SkillSettings {
	return {
		enabled: raw?.enabled === true,
		path: normalizeSkillsPath(raw?.path),
		shareCredentials: raw?.shareCredentials === true,
	};
}

export function normalizeFolderOverrides(raw: unknown): Record<string, FolderOverride> {
	const overrides = Object.create(null) as Record<string, FolderOverride>;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return overrides;
	for (const [path, value] of Object.entries(raw as Record<string, unknown>)) {
		const key = path.trim().replace(/^\/+|\/+$/g, "");
		const entry = value as Record<string, unknown> | null;
		if (!entry || typeof entry !== "object") continue;
		const datasource = typeof entry.datasource === "string" ? entry.datasource.trim() : "";
		const refresh = Number(entry.refreshInterval);
		const override: FolderOverride = {};
		if (datasource && DATASOURCE_PATTERN.test(datasource)) override.datasource = datasource;
		if (Number.isFinite(refresh) && refresh >= 5) override.refreshInterval = refresh;
		if (override.datasource || override.refreshInterval) overrides[key] = override;
	}
	return overrides;
}
