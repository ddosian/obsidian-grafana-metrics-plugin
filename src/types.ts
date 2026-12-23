import type { TFile } from "obsidian";

export interface MetricTarget {
	host: string;
	datasource: string | null;
	refreshInterval: number;
	variables: Record<string, string>;
}

export interface MetricSnapshot {
	value: number | null;
	timestamp: string;
	series?: number[];
	alertState?: string;
}

export interface GrafanaAlertRule {
	expr: string;
	state: string;
	name: string;
}

export interface BasesTableCell {
	renderer?: { entry?: { file?: TFile } };
}

export interface BasesTableView {
	containerEl?: HTMLElement;
	getCellFromDom?: (element: Element) => BasesTableCell | null;
}

export const DATASOURCE_PROPERTY_NAME = "datasource";
export const REFRESH_PROPERTY_NAMES = ["refresh", "refreshInterval"];
export const INLINE_METRIC_STYLE = "inline";
export const MAX_CONCURRENT_REQUESTS = 4;
