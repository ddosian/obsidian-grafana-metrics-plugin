import {
	App,
	ColorComponent,
	DropdownComponent,
	MarkdownView,
	Menu,
	Modal,
	Notice,
	Platform,
	Plugin,
	PluginSettingTab,
	requestUrl,
	requireApiVersion,
	Setting,
	SettingDefinitionItem,
	TFile,
	setIcon,
} from "obsidian";
import {
	DATASOURCE_PATTERN,
	EXPRESSION_SEPARATOR,
	matchMetricQuery,
	type MetricQuery,
} from "./metric-query";
import {
	hasMetricStyle,
	normalizeMetricStyle,
	type MetricStyle,
	type MetricThreshold,
} from "./metric-style";
import { LEGACY_SECRET_TOKEN_ID, recoverTokenSecretId } from "./token-secret";

interface SystemMonitorSettings {
	refreshInterval: number;
	grafanaUrl: string;
	tokenSecretId: string;
	linkToGrafana: boolean;
	grafanaDashboardUrl: string;
	showAlertState: boolean;
}

interface FolderOverride {
	datasource?: string;
	refreshInterval?: number;
}

interface GrafanaMetricsSettings {
	monitor: SystemMonitorSettings;
	metricStyles: Record<string, MetricStyle>;
	folderOverrides: Record<string, FolderOverride>;
}

interface MetricTarget {
	host: string;
	datasource: string | null;
	refreshInterval: number;
	variables: Record<string, string>;
}

interface MetricSnapshot {
	value: number | null;
	timestamp: string;
	series?: number[];
	alertState?: string;
}

interface GrafanaAlertRule {
	expr: string;
	state: string;
	name: string;
}

const DEFAULT_MONITOR_REFRESH = 30;
const REQUEST_TIMEOUT_MS = 15000;
const DATASOURCE_PROPERTY_NAME = "datasource";
const REFRESH_PROPERTY_NAMES = ["refresh", "refreshInterval"];
const MAX_CONCURRENT_REQUESTS = 4;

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

interface BasesTableCell {
	renderer?: { entry?: { file?: TFile } };
}

interface BasesTableView {
	containerEl?: HTMLElement;
	getCellFromDom?: (element: Element) => BasesTableCell | null;
}

function findKey(object: Record<string, unknown>, requestedKey: string): string | undefined {
	if (Object.prototype.hasOwnProperty.call(object, requestedKey)) return requestedKey;
	const normalized = requestedKey.toLocaleLowerCase();
	return Object.keys(object).find((key) => key.toLocaleLowerCase() === normalized);
}

function displayValue(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (Array.isArray(value)) return value.length > 0 ? String(value[0]) : "";
	if (typeof value === "object") return JSON.stringify(value);
	if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") return String(value);
	return JSON.stringify(value) ?? "";
}


function metricIconFor(propertyName: string): string {
	const name = propertyName.toLocaleLowerCase();
	if (name.includes("cpu")) return "cpu";
	if (name.includes("ram") || name.includes("mem")) return "memory-stick";
	if (name.includes("storage") || name.includes("disk")) return "hard-drive";
	return "activity";
}

function metricIconFallback(icon: string): string {
	return icon === "activity" ? "circle" : "activity";
}

function normalizeFolderOverrides(raw: unknown): Record<string, FolderOverride> {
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

function setMetricIcon(element: HTMLElement, primary: string, fallback: string): void {
	setIcon(element, primary);
	const svg = element.querySelector("svg");
	if (!svg || svg.childElementCount === 0) {
		element.replaceChildren();
		setIcon(element, fallback);
	}
}

function formatUptime(seconds: number): string {
	if (!Number.isFinite(seconds)) return "-";
	let remaining = Math.max(0, Math.floor(seconds));
	const years = Math.floor(remaining / 31536000);
	remaining -= years * 31536000;
	const months = Math.floor(remaining / 2592000);
	remaining -= months * 2592000;
	const days = Math.floor(remaining / 86400);
	remaining -= days * 86400;
	const hours = Math.floor(remaining / 3600);
	remaining -= hours * 3600;
	const minutes = Math.floor(remaining / 60);
	remaining -= minutes * 60;
	const parts: string[] = [];
	if (years) parts.push(`${years}y`);
	if (months) parts.push(`${months}mo`);
	if (days) parts.push(`${days}d`);
	if (hours) parts.push(`${hours}h`);
	if (minutes) parts.push(`${minutes}m`);
	if (remaining || parts.length === 0) parts.push(`${remaining}s`);
	return parts.join(" ");
}

function formatBytes(value: number): string {
	const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
	let amount = Math.abs(value);
	let index = 0;
	while (amount >= 1024 && index < units.length - 1) {
		amount /= 1024;
		index += 1;
	}
	const sign = value < 0 ? "-" : "";
	return `${sign}${Number(amount.toFixed(index === 0 ? 0 : 2))} ${units[index]}`;
}

function formatMetricValue(
	value: number | null,
	unit: string,
	precision = -1,
	compact = false,
): string {
	if (value === null) return "-";
	if (unit === "duration" || unit === "uptime") return formatUptime(value);
	if (unit === "bytes" || unit === "byte") return formatBytes(value);
	const digits = precision >= 0 ? precision : 2;
	const text = compact
		? new Intl.NumberFormat(undefined, {
			notation: "compact",
			maximumFractionDigits: digits,
		}).format(value)
		: precision >= 0
			? value.toFixed(precision)
			: String(Number(value.toFixed(digits)));
	if (unit === "percent") return `${text}%`;
	return `${text}${unit}`;
}

function sparklinePoints(values: number[]): string {
	if (values.length < 2) return "";
	const width = 100;
	const height = 24;
	const padding = 1;
	const step = Math.max(1, Math.ceil(values.length / 60));
	const sampled: number[] = [];
	for (let index = 0; index < values.length; index += step) sampled.push(values[index]);
	if (sampled[sampled.length - 1] !== values[values.length - 1]) {
		sampled.push(values[values.length - 1]);
	}
	let min = Infinity;
	let max = -Infinity;
	for (const value of sampled) {
		if (value < min) min = value;
		if (value > max) max = value;
	}
	const span = max - min;
	const xStep = sampled.length > 1 ? width / (sampled.length - 1) : width;
	return sampled
		.map((value, index) => {
			const x = index * xStep;
			const y = span === 0
				? height / 2
				: padding + (height - padding * 2) * (1 - (value - min) / span);
			return `${x.toFixed(1)},${y.toFixed(1)}`;
		})
		.join(" ");
}

function aggregateNumbers(values: number[], aggregation: string): number | null {
	if (values.length === 0) return null;
	if (aggregation === "max") return Math.max(...values);
	if (aggregation === "min") return Math.min(...values);
	const sum = values.reduce((total, value) => total + value, 0);
	return aggregation === "avg" ? sum / values.length : sum;
}

function aggregateSeries(series: number[][], aggregation: string): number[] {
	const length = series.reduce((max, values) => Math.max(max, values.length), 0);
	const aggregated: number[] = [];
	for (let index = 0; index < length; index += 1) {
		const values: number[] = [];
		for (const item of series) {
			const value = item[index];
			if (value !== undefined && Number.isFinite(value)) values.push(value);
		}
		const value = aggregateNumbers(values, aggregation);
		if (value !== null) aggregated.push(value);
	}
	return aggregated;
}

function applyTemplateVariables(expression: string, variables: Record<string, string>): string {
	return expression.replace(/\$(\$|[A-Za-z_][A-Za-z0-9_]*)/g, (match, name: string) => {
		if (name === "$") return "$";
		const value = variables[name] ?? variables[name.toLocaleLowerCase()];
		return value === undefined ? match : value;
	});
}

function parseNumber(value: unknown): number | null {
	if (value === null || value === undefined || typeof value === "boolean" || value === "") {
		return null;
	}
	const number = Number(value);
	return Number.isFinite(number) ? number : null;
}

interface GrafanaFrameResult {
	frames?: Array<{
		schema?: { fields?: Array<{ type?: string }> };
		data?: { values?: unknown[] };
	}>;
}

function numberValues(result: unknown, rangeQuery = false): number[] | number | null {
	const frame = (result as GrafanaFrameResult | undefined)?.frames?.[0];
	const fields = frame?.schema?.fields ?? [];
	const values = frame?.data?.values ?? [];
	for (let index = 0; index < fields.length; index += 1) {
		if (!fields[index] || fields[index].type !== "number") continue;
		const fieldValues = values[index];
		if (!Array.isArray(fieldValues)) return rangeQuery ? [] : null;
		if (rangeQuery) {
			return fieldValues
				.map((item) => parseNumber(item))
				.filter((item): item is number => item !== null);
		}
		return fieldValues.length > 0 ? parseNumber(fieldValues[0]) : null;
	}
	return rangeQuery ? [] : null;
}

function isLoopbackHost(hostname: string): boolean {
	const host = hostname.toLowerCase();
	return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new Error(`Request timed out after ${ms / 1000}s`)), ms);
		promise.then(
			(value) => {
				window.clearTimeout(timer);
				resolve(value);
			},
			(error: unknown) => {
				window.clearTimeout(timer);
				reject(error instanceof Error ? error : new Error(String(error)));
			},
		);
	});
}

export default class GrafanaMetricsPlugin extends Plugin {
	settings: GrafanaMetricsSettings = {
		monitor: {
			refreshInterval: DEFAULT_MONITOR_REFRESH,
			grafanaUrl: "",
			tokenSecretId: "",
			linkToGrafana: true,
			grafanaDashboardUrl: "",
			showAlertState: false,
		},
		metricStyles: Object.create(null) as Record<string, MetricStyle>,
		folderOverrides: Object.create(null) as Record<string, FolderOverride>,
	};
	private refreshTimer: number | null = null;
	private mutationObserver: MutationObserver | null = null;
	private metricRefreshTimer: number | null = null;
	private metricCache = new Map<string, { data: MetricSnapshot; expiresAt: number }>();
	private metricPending = new Map<string, Promise<MetricSnapshot>>();
	private activeRequests = 0;
	private requestQueue: Array<() => void> = [];
	private alertRulesCache: { rules: GrafanaAlertRule[]; expiresAt: number } | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.addSettingTab(new GrafanaMetricsSettingTab(this.app, this));

		this.startMetricTimer();
		this.addCommand({
			id: "refresh-metrics",
			name: "Refresh metrics",
			callback: () => this.refreshAllMetrics(),
		});
		this.registerMarkdownCodeBlockProcessor("grafana-panel", (source, el) => {
			this.renderGrafanaPanel(source, el);
		});

		this.registerDomEvent(
			activeDocument,
			"contextmenu",
			(event) => {
				const target = event.target;
				if (!(target instanceof Element)) return;
				const propertyEl = target.closest<HTMLElement>(".metadata-property[data-property-key]");
				const propertyName = propertyEl?.dataset.propertyKey?.trim();
				if (!propertyEl || !propertyName) return;
				const file = this.getFileForElement(propertyEl);
				if (!file) return;
				if (!matchMetricQuery(this.getPropertyValue(file, propertyName))) return;
				event.preventDefault();
				event.stopPropagation();
				this.openMetricContextMenu(event, propertyName);
			},
			true,
		);

		this.registerDomEvent(
			activeDocument,
			"scroll",
			(event) => {
				const target = event.target;
				if (!(target instanceof Element)) return;
				if (target.closest(".bases-view, .bases-embed, .block-language-base")) {
					this.scheduleRefresh();
				}
			},
			true,
		);

		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.scheduleRefresh()));
		this.registerEvent(this.app.workspace.on("layout-change", () => this.scheduleRefresh()));
		this.registerEvent(
			this.app.metadataCache.on("changed", () => {
				this.scheduleRefresh();
			}),
		);

		this.mutationObserver = new MutationObserver((mutations) => {
			if (this.mutationsContainMetrics(mutations)) this.scheduleRefresh(0);
		});
		this.mutationObserver.observe(activeDocument.body, { childList: true, subtree: true });
		this.register(() => this.mutationObserver?.disconnect());

		this.app.workspace.onLayoutReady(() => this.refreshMetrics());
	}

	onunload(): void {
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		if (this.metricRefreshTimer !== null) window.clearInterval(this.metricRefreshTimer);
		this.metricCache.clear();
		this.metricPending.clear();
		this.requestQueue = [];
		activeDocument
			.querySelectorAll<HTMLElement>(".metadata-property-value.fd-has-metric, .bases-table-cell.fd-has-metric")
			.forEach((el) => {
				el.classList.remove("fd-has-metric");
			});
		activeDocument.querySelectorAll(".fd-metric-host").forEach((el) => el.remove());
	}

	async loadSettings(): Promise<void> {
		const saved = (await this.loadData()) as Partial<GrafanaMetricsSettings> | null;
		const savedMonitor = saved?.monitor;
		const interval = Number(savedMonitor?.refreshInterval);
		const metricStyles = Object.create(null) as Record<string, MetricStyle>;
		const savedStyles = saved?.metricStyles as Record<string, Partial<MetricStyle>> | undefined;
		if (savedStyles && typeof savedStyles === "object") {
			for (const [name, style] of Object.entries(savedStyles)) {
				const key = name.trim().toLocaleLowerCase();
				if (!key) continue;
				const raw = style as (Partial<MetricStyle> & Record<string, unknown>) | undefined;
				if (raw && (raw.icon || raw.color || Array.isArray(raw.thresholds) ||
					raw.warnAt != null || raw.critAt != null)) {
					metricStyles[key] = normalizeMetricStyle(raw);
				}
			}
		}
		this.settings = {
			monitor: {
				refreshInterval:
					Number.isFinite(interval) && interval > 0 ? interval : DEFAULT_MONITOR_REFRESH,
				grafanaUrl: typeof savedMonitor?.grafanaUrl === "string" ? savedMonitor.grafanaUrl : "",
				tokenSecretId:
					typeof savedMonitor?.tokenSecretId === "string"
						? savedMonitor.tokenSecretId.trim()
						: "",
				linkToGrafana: savedMonitor?.linkToGrafana !== false,
				grafanaDashboardUrl:
					typeof savedMonitor?.grafanaDashboardUrl === "string"
						? savedMonitor.grafanaDashboardUrl.trim()
						: "",
				showAlertState: savedMonitor?.showAlertState === true,
			},
			metricStyles,
			folderOverrides: normalizeFolderOverrides(saved?.folderOverrides),
		};
		if (!this.settings.monitor.tokenSecretId) await this.migrateTokenSecretId();
	}

	// Earlier versions stored the token under a fixed secret ID, and the settings
	// control could store the secret's ID as if it were the token itself. Recover
	// the secret ID so existing installs keep working after the upgrade.
	private async migrateTokenSecretId(): Promise<void> {
		const storage = this.app.secretStorage;
		const secretIds = storage.listSecrets().filter((id) => storage.getSecret(id));
		const secretId = recoverTokenSecretId(secretIds, storage.getSecret(LEGACY_SECRET_TOKEN_ID));
		if (!secretId) return;
		this.settings.monitor.tokenSecretId = secretId;
		await this.saveData(this.settings);
	}

	async saveSettings(): Promise<void> {
		this.metricCache.clear();
		this.alertRulesCache = null;
		this.startMetricTimer();
		await this.saveData(this.settings);
		this.refreshMetrics();
	}

	exportSettings(): void {
		const data = JSON.stringify({
			monitor: this.settings.monitor,
			metricStyles: this.settings.metricStyles,
			folderOverrides: this.settings.folderOverrides,
		}, null, 2);
		const blob = new Blob([data], { type: "application/json" });
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = "grafana-metrics-settings.json";
	anchor.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
		new Notice("Grafana Metrics settings exported.");
	}

	async importSettings(raw: string): Promise<void> {
		let parsed: Partial<GrafanaMetricsSettings>;
		try {
			parsed = JSON.parse(raw) as Partial<GrafanaMetricsSettings>;
		} catch {
			throw new Error("Settings JSON is not valid");
		}
		if (!parsed || typeof parsed !== "object") throw new Error("Settings JSON must be an object");
		const monitor = (parsed.monitor ?? {}) as Partial<SystemMonitorSettings>;
		const interval = Number(monitor.refreshInterval);
		this.settings.monitor = {
			refreshInterval: Number.isFinite(interval) && interval >= 5 ? interval : DEFAULT_MONITOR_REFRESH,
			grafanaUrl: typeof monitor.grafanaUrl === "string" ? monitor.grafanaUrl.trim() : "",
			tokenSecretId: typeof monitor.tokenSecretId === "string" ? monitor.tokenSecretId.trim() : "",
			linkToGrafana: monitor.linkToGrafana !== false,
			grafanaDashboardUrl:
				typeof monitor.grafanaDashboardUrl === "string" ? monitor.grafanaDashboardUrl.trim() : "",
			showAlertState: monitor.showAlertState === true,
		};
		const styles = Object.create(null) as Record<string, MetricStyle>;
		for (const [name, style] of Object.entries(parsed.metricStyles ?? {})) {
			const key = name.trim().toLocaleLowerCase();
			if (!key) continue;
			const normalized = normalizeMetricStyle(style);
			if (hasMetricStyle(normalized)) styles[key] = normalized;
		}
		this.settings.metricStyles = styles;
		this.settings.folderOverrides = normalizeFolderOverrides(parsed.folderOverrides);
		await this.saveSettings();
		new Notice("Grafana Metrics settings imported.");
	}

	async resetSettings(): Promise<void> {
		this.settings.monitor = {
			refreshInterval: DEFAULT_MONITOR_REFRESH,
			grafanaUrl: "",
			tokenSecretId: "",
			linkToGrafana: true,
			grafanaDashboardUrl: "",
			showAlertState: false,
		};
		this.settings.metricStyles = Object.create(null) as Record<string, MetricStyle>;
		this.settings.folderOverrides = Object.create(null) as Record<string, FolderOverride>;
		await this.saveSettings();
		new Notice("Grafana Metrics settings reset. Obsidian secrets were not changed.");
	}

	async testConnection(): Promise<void> {
		try {
			this.grafanaToken();
			const url = this.grafanaUrl();
			const sources = await this.grafanaRequest("GET", "/api/datasources");
			if (!Array.isArray(sources)) throw new Error("Unexpected Grafana data source response");
			const prometheus = sources.filter(
				(source: { type?: string }) => source && source.type === "prometheus",
			);
			if (prometheus.length === 0) {
				throw new Error("Connected, but no Prometheus data source was found");
			}
			new Notice(
				`Grafana connection OK (${url}) - ${prometheus.length} Prometheus data source${prometheus.length === 1 ? "" : "s"} found`,
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : "Unknown error";
			new Notice(`Grafana connection failed: ${message}`, 10000);
		}
	}

	private renderGrafanaPanel(source: string, el: HTMLElement): void {
		el.replaceChildren();
		const options: Record<string, string> = {};
		const trimmed = source.trim();
		if (trimmed.startsWith("{")) {
			try {
				const parsed = JSON.parse(trimmed) as Record<string, unknown>;
				for (const [key, value] of Object.entries(parsed)) options[key.toLowerCase()] = String(value);
			} catch {
				// Fall through to key/value parsing.
			}
		}
		if (Object.keys(options).length === 0) {
			for (const line of source.split(/\r?\n/)) {
				const match = line.match(/^\s*([A-Za-z0-9_-]+)\s*[:=]\s*(.+?)\s*$/);
				if (match) options[match[1].toLocaleLowerCase()] = match[2].replace(/^['"]|['"]$/g, "");
			}
		}
		let url = options.url ?? "";
		if (!url && options.dashboard) {
			const base = this.settings.monitor.grafanaUrl.trim().replace(/\/+$/, "");
			if (base) {
				const slug = options.slug ? `/${options.slug}` : "";
				const panel = options.panel ? `viewPanel=${encodeURIComponent(options.panel)}&` : "";
				url = `${base}/d/${encodeURIComponent(options.dashboard)}${slug}?${panel}kiosk`;
			}
		}
		if (!url) {
			el.createDiv({ cls: "fd-grafana-panel-error", text: "Set a Grafana panel URL or dashboard and panel IDs." });
			return;
		}
		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			el.createDiv({ cls: "fd-grafana-panel-error", text: "The Grafana panel URL is not valid." });
			return;
		}
		if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))) {
			el.createDiv({ cls: "fd-grafana-panel-error", text: "Grafana panel URLs must use HTTPS." });
			return;
		}
		const height = Math.max(120, Math.min(1200, Number(options.height) || 320));
		const wrapper = el.createDiv({ cls: "fd-grafana-panel" });
		wrapper.createEl("iframe", {
			attr: {
				src: url,
				height: String(height),
				loading: "lazy",
				title: options.title ?? "Grafana panel",
			},
		});
		wrapper.createEl("a", {
			text: "Open in Grafana",
			href: url,
			attr: { target: "_blank", rel: "noopener" },
		});
	}

	private async alertStateFor(expression: string): Promise<string> {
		try {
			const rules = await this.loadAlertRules();
			const query = expression.trim();
			const rule = rules.find((item) =>
				item.expr && (item.expr.includes(query) || query.includes(item.expr)),
			);
			const state = rule?.state.toLocaleLowerCase() ?? "";
			return state === "firing" || state === "pending" || state === "alerting" ? state : "";
		} catch {
			return "";
		}
	}

	private async loadAlertRules(): Promise<GrafanaAlertRule[]> {
		const now = Date.now();
		if (this.alertRulesCache && this.alertRulesCache.expiresAt > now) {
			return this.alertRulesCache.rules;
		}
		const payload = await this.grafanaRequest("GET", "/api/prometheus/grafana/api/v1/rules");
		const groups = (payload as {
			data?: { groups?: Array<{ rules?: Array<Record<string, unknown>> }> };
		} | null)?.data?.groups ?? [];
		const rules: GrafanaAlertRule[] = [];
		for (const group of groups) {
			for (const item of group.rules ?? []) {
				const expr = typeof item.expr === "string"
					? item.expr
					: typeof item.query === "string" ? item.query : "";
				const state = typeof item.state === "string"
					? item.state
					: typeof item.health === "string" ? item.health : "";
				const name = typeof item.name === "string" ? item.name : "";
				if (expr || state) rules.push({ expr, state, name });
			}
		}
		this.alertRulesCache = {
			rules,
			expiresAt: now + this.metricRefreshSeconds() * 1000,
		};
		return rules;
	}

	private mutationsContainMetrics(mutations: MutationRecord[]): boolean {
		for (const mutation of mutations) {
			const target = mutation.target.nodeType === Node.ELEMENT_NODE
				? (mutation.target as Element)
				: null;
			if (target?.closest(".fd-metric-host, .fd-dropdown-host")) continue;
			if (target?.closest(".bases-table-container")) return true;
			for (const added of Array.from(mutation.addedNodes)) {
				if (added.nodeType !== Node.ELEMENT_NODE) continue;
				const node = added as Element;
				if (node.closest(".fd-metric-host, .fd-dropdown-host")) continue;
				if (
					node.matches(
						".metadata-property, .metadata-container, .markdown-source-view, .markdown-reading-view, .bases-view, .bases-td, .bases-rendered-value",
					) || node.querySelector(".metadata-property, .bases-td[data-property], .bases-rendered-value")
				) {
					return true;
				}
			}
		}
		return false;
	}

	private scheduleRefresh(delay = 40): void {
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = null;
			this.refreshMetrics();
		}, delay);
	}

	refreshMetrics(): void {
		activeDocument.querySelectorAll<HTMLElement>(".metadata-property[data-property-key]").forEach((propertyEl) => {
			const propertyKey = propertyEl.dataset.propertyKey ?? "";
			const valueEl = propertyEl.querySelector<HTMLElement>(".metadata-property-value");
			if (!valueEl) return;
			const file = this.getFileForElement(propertyEl);
			const rawValue = file ? this.getPropertyValue(file, propertyKey) : "";
			const metricQuery = matchMetricQuery(rawValue);
			if (metricQuery) {
				if (file) this.renderMetric(valueEl, file, propertyKey, metricQuery);
				else this.renderUnavailableMetric(valueEl, "Open a note to view live metrics.");
				return;
			}
			valueEl.classList.remove("fd-has-metric");
			valueEl.querySelector(":scope > .fd-metric-host")?.remove();
		});
		this.refreshBaseMetrics();
	}

	private refreshBaseMetrics(): void {
		activeDocument
			.querySelectorAll<HTMLElement>(".bases-td[data-property] > .bases-table-cell")
			.forEach((cell) => {
				const propertyId = cell.parentElement?.dataset.property ?? "";
				const propertyName = propertyId.startsWith("note.")
					? propertyId.slice(5)
					: propertyId.startsWith("file.") || propertyId.startsWith("formula.")
						? ""
						: propertyId;
				const file = this.getFileForBaseCell(cell);
				const rawValue = file && propertyName ? this.getPropertyValue(file, propertyName) : "";
				const metricQuery = matchMetricQuery(rawValue);
				if (metricQuery && file) {
					this.renderMetric(cell, file, propertyName, metricQuery);
					return;
				}
				cell.classList.remove("fd-has-metric");
				cell.querySelector(":scope > .fd-metric-host")?.remove();
			});
	}

	private openMetricContextMenu(event: MouseEvent, propertyName: string): void {
		const key = propertyName.trim().toLocaleLowerCase();
		const rawStyle = this.settings.metricStyles[key];
		const menu = new Menu();
		menu.setUseNativeMenu(false);
		menu.addItem((item) =>
			item.setTitle(`Grafana metrics: ${propertyName}`).setIsLabel(true),
		);
		menu.addItem((item) =>
			item.setTitle("Edit icon, colour and limits...").setIcon("palette").onClick(() => {
				new MetricStyleModal(this.app, propertyName, rawStyle, (updated) => {
					this.setMetricStyle(propertyName, updated);
				}).open();
			}),
		);
		if (rawStyle) {
			menu.addItem((item) =>
				item
					.setTitle("Use default style")
					.setIcon("rotate-ccw")
					.onClick(() => this.clearMetricStyle(propertyName)),
			);
		}
		menu.addItem((item) =>
			item.setTitle("Refresh metrics now").setIcon("refresh-cw").onClick(() => this.refreshAllMetrics()),
		);
		menu.showAtMouseEvent(event);
	}


	private getFileForBaseCell(cell: HTMLElement): TFile | null {
		// Unlike the file.name cell, the table's cell model remains available when
		// horizontal scrolling removes that column from the DOM.
		for (const leaf of this.app.workspace.getLeavesOfType("bases")) {
			const tableView = (leaf.view as unknown as {
				controller?: { view?: BasesTableView };
			}).controller?.view;
			if (!tableView?.containerEl?.contains(cell) || !tableView.getCellFromDom) continue;
			const file = tableView.getCellFromDom(cell)?.renderer?.entry?.file;
			if (file instanceof TFile) return file;
		}

		// Embedded bases do not have a workspace leaf, so retain the DOM fallback.
		const row = cell.closest(".bases-tr");
		const fileCell = row?.querySelector<HTMLElement>('.bases-td[data-property="file.name"]');
		// Bases renders its file link as a span.internal-link, not an anchor.
		const link = fileCell?.querySelector<HTMLElement>(".internal-link[data-href]");
		const explicitPath = link?.dataset.path ?? fileCell?.dataset.path;
		if (explicitPath) {
			const file = this.app.vault.getAbstractFileByPath(explicitPath);
			if (file instanceof TFile) return file;
		}

		const linkPath = link?.getAttribute("data-href") ?? link?.getAttribute("href");
		if (!linkPath) return null;
		const directFile = this.app.vault.getAbstractFileByPath(linkPath);
		if (directFile instanceof TFile) return directFile;
		return this.app.metadataCache.getFirstLinkpathDest(linkPath, this.getSourcePathForElement(cell));
	}

	private getSourcePathForElement(element: HTMLElement): string {
		for (const viewType of ["bases", "markdown"]) {
			for (const leaf of this.app.workspace.getLeavesOfType(viewType)) {
				if (!leaf.view.containerEl.contains(element)) continue;
				const file = (leaf.view as unknown as { file?: TFile | null }).file;
				if (file) return file.path;
			}
		}
		return "";
	}

	private getFileForElement(element: HTMLElement): TFile | null {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			if (leaf.view instanceof MarkdownView && leaf.view.containerEl.contains(element)) {
				return leaf.view.file;
			}
		}
		return this.app.workspace.getActiveFile();
	}

	private getPropertyValue(file: TFile, fieldName: string): string {
		const frontmatter: Record<string, unknown> | undefined =
			this.app.metadataCache.getFileCache(file)?.frontmatter;
		if (!frontmatter) return "";
		const key = findKey(frontmatter, fieldName);
		return key ? displayValue(frontmatter[key]) : "";
	}

	private metricStyle(propertyName: string): MetricStyle {
		return normalizeMetricStyle(this.settings.metricStyles[propertyName.trim().toLocaleLowerCase()]);
	}

	setMetricStyle(propertyName: string, raw: Partial<MetricStyle>): void {
		const key = propertyName.trim().toLocaleLowerCase();
		if (!key) return;
		const style = normalizeMetricStyle(raw);
		if (hasMetricStyle(style)) this.settings.metricStyles[key] = style;
		else delete this.settings.metricStyles[key];
		void this.saveSettings();
	}

	clearMetricStyle(propertyName: string): void {
		const key = propertyName.trim().toLocaleLowerCase();
		if (!key) return;
		delete this.settings.metricStyles[key];
		void this.saveSettings();
	}

	private folderOverride(path: string): FolderOverride {
		let current = path.trim().replace(/^\/+|\/+$/g, "");
		while (true) {
			const found = this.settings.folderOverrides[current];
			if (found) return found;
			if (!current) return {};
			const separator = current.lastIndexOf("/");
			current = separator < 0 ? "" : current.slice(0, separator);
		}
	}

	private metricTarget(file: TFile): MetricTarget {
		const frontmatter =
			this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
		const folder = this.folderOverride(file.parent?.path ?? "");
		// The note name is the node_exporter host, matching monitor blocks.
		const host = file.basename
			.toLocaleLowerCase()
			.replace(/[^a-z0-9._-]+/g, "-")
			.replace(/^-+|-+$/g, "") || "localhost";
		// The datasource property selects which Prometheus instance to query,
		// matched by UID first and then by name, just like monitor blocks.
		const datasourceKey = findKey(frontmatter, DATASOURCE_PROPERTY_NAME);
		const noteDatasource = datasourceKey ? displayValue(frontmatter[datasourceKey]).trim() : "";
		const datasource = noteDatasource || folder.datasource || "";
		const refreshKey = REFRESH_PROPERTY_NAMES.map((name) => findKey(frontmatter, name)).find(Boolean);
		const noteRefresh = refreshKey ? Number(displayValue(frontmatter[refreshKey])) : NaN;
		const globalRefresh = Number.isFinite(this.settings.monitor.refreshInterval) &&
			this.settings.monitor.refreshInterval > 0
			? this.settings.monitor.refreshInterval
			: DEFAULT_MONITOR_REFRESH;
		const refreshInterval = Number.isFinite(noteRefresh) && noteRefresh >= 5
			? noteRefresh
			: folder.refreshInterval ?? globalRefresh;
		const variables: Record<string, string> = {
			host,
			datasource,
			file: file.basename,
			filename: file.basename,
			path: file.path,
			today: new Date().toISOString().slice(0, 10),
		};
		for (const [key, value] of Object.entries(frontmatter)) {
			const text = displayValue(value).trim();
			if (!text) continue;
			variables[key] = text;
			variables[key.toLocaleLowerCase()] = text;
		}
		variables.host = host;
		return {
			host,
			datasource: datasource && DATASOURCE_PATTERN.test(datasource) ? datasource : null,
			refreshInterval,
			variables,
		};
	}

	private grafanaLink(target: MetricTarget, query: MetricQuery): string {
		if (!this.settings.monitor.linkToGrafana) return "";
		const dashboard = this.settings.monitor.grafanaDashboardUrl.trim();
		if (dashboard) {
			try {
				new URL(dashboard);
				return dashboard;
			} catch {
				return "";
			}
		}
		const base = this.settings.monitor.grafanaUrl.trim().replace(/\/+$/, "");
		if (!base) return "";
		try {
			new URL(base);
		} catch {
			return "";
		}
		const expression = applyTemplateVariables(query.expressions[0], target.variables);
		const range = query.range || "1h";
		const left = {
			datasource: target.datasource ?? "",
			queries: [{ refId: "A", expr: expression, range: true, instant: false }],
			range: { from: `now-${range}`, to: "now" },
		};
		return `${base}/explore?left=${encodeURIComponent(JSON.stringify(left))}`;
	}

	private metricCacheKey(target: MetricTarget, query: MetricQuery): string {
		return `${target.host}\n${target.datasource ?? ""}\n${query.expressions.join(EXPRESSION_SEPARATOR)}\n${query.range}\n${query.aggregation}`;
	}

	private metricRefreshSeconds(target?: MetricTarget): number {
		if (target) return Math.max(5, target.refreshInterval);
		const seconds = this.settings.monitor.refreshInterval;
		return Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_MONITOR_REFRESH;
	}

	private startMetricTimer(): void {
		if (this.metricRefreshTimer !== null) window.clearInterval(this.metricRefreshTimer);
		const seconds = Math.max(5, Math.round(this.settings.monitor.refreshInterval));
		this.metricRefreshTimer = this.registerInterval(
			window.setInterval(() => this.refreshMetricWidgets(), seconds * 1000),
		);
	}

	refreshAllMetrics(): void {
		this.metricCache.clear();
		this.refreshMetricWidgets();
	}

	private async withRequestSlot<T>(task: () => Promise<T>): Promise<T> {
		if (this.activeRequests >= MAX_CONCURRENT_REQUESTS) {
			await new Promise<void>((resolve) => this.requestQueue.push(resolve));
		}
		this.activeRequests += 1;
		try {
			return await task();
		} finally {
			this.activeRequests -= 1;
			this.requestQueue.shift()?.();
		}
	}

	private refreshMetricWidgets(): void {
		activeDocument.querySelectorAll<HTMLElement>(".fd-metric-host[data-metric-property]").forEach((host) => {
			if (!host.isConnected) return;
			const valueEl = host.parentElement;
			if (!valueEl) return;
			const property = host.dataset.metricProperty ?? "";
			const path = host.dataset.notePath ?? "";
			const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
			const query = file instanceof TFile && property
				? matchMetricQuery(this.getPropertyValue(file, property))
				: null;
			if (!query || !(file instanceof TFile)) {
				valueEl.classList.remove("fd-has-metric");
				host.remove();
				return;
			}
			this.renderMetric(valueEl, file, property, query);
		});
	}

	private renderUnavailableMetric(valueEl: HTMLElement, message: string): void {
		valueEl.classList.add("fd-has-metric");
		let host = valueEl.querySelector<HTMLElement>(":scope > .fd-metric-host");
		if (!host) {
			host = valueEl.createDiv({ cls: "fd-metric-host" });
		}
		this.paintMetric(host, "metric", null, null, "error", message);
	}

	private renderMetric(valueEl: HTMLElement, file: TFile, propertyName: string, query: MetricQuery): void {
		valueEl.classList.add("fd-has-metric");
		let found = valueEl.querySelector<HTMLElement>(":scope > .fd-metric-host");
		if (!found) {
			found = valueEl.createDiv({ cls: "fd-metric-host" });
		}
		const host = found;
		const target = this.metricTarget(file);
		const cacheKey = this.metricCacheKey(target, query);
		const link = this.grafanaLink(target, query);
		host.dataset.metricProperty = propertyName;
		host.dataset.notePath = file.path;
		host.dataset.cacheKey = cacheKey;

		if (!Platform.isDesktop) {
			this.paintMetric(host, propertyName, query, null, "error", "Live metrics are available on desktop only", link);
			return;
		}

		const cached = this.metricCache.get(cacheKey);
		if (cached && cached.expiresAt > Date.now()) {
			this.paintMetric(host, propertyName, query, cached.data, "ready", "", link);
			return;
		}

		this.paintMetric(
			host,
			propertyName,
			query,
			cached?.data ?? null,
			cached ? "stale" : "loading",
			cached ? "Refreshing" : "",
			link,
		);
		void this.fetchMetric(target, query)
			.then((data) => {
				if (!host.isConnected || host.dataset.cacheKey !== cacheKey) return;
				this.paintMetric(host, propertyName, query, data, "ready", "", link);
			})
			.catch((error: unknown) => {
				if (!host.isConnected || host.dataset.cacheKey !== cacheKey) return;
				const message = error instanceof Error ? error.message : "Could not load metrics";
				const lastGood = this.metricCache.get(cacheKey) ?? cached;
				if (lastGood) {
					this.paintMetric(host, propertyName, query, lastGood.data, "stale", message, link);
				} else {
					this.paintMetric(host, propertyName, query, null, "error", message, link);
				}
			});
	}

	private paintMetric(
		host: HTMLElement,
		propertyName: string,
		query: MetricQuery | null,
		snapshot: MetricSnapshot | null,
		state: "ready" | "stale" | "loading" | "error",
		message = "",
		link = "",
	): void {
		const style = this.metricStyle(propertyName);
		const icon = state === "error"
			? "alert-triangle"
			: style.icon || metricIconFor(propertyName);
		const numberValue = snapshot?.value ?? null;
		let color = state === "error" ? "" : style.color;
		if ((state === "ready" || state === "stale") && numberValue !== null) {
			for (const threshold of style.thresholds) {
				if (numberValue >= threshold.at) color = threshold.color;
			}
		}
		const hasValue = state === "ready" || state === "stale";
		const renderKey = JSON.stringify([
			propertyName,
			query?.expressions.join(EXPRESSION_SEPARATOR) ?? "",
			query?.unit ?? "",
			query?.range ?? "",
			query?.aggregation ?? "",
			query?.precision ?? -1,
			query?.compact ?? false,
			link,
			style.icon,
			style.color,
			style.thresholds,
			state,
			hasValue
				? [snapshot?.value, snapshot?.timestamp, snapshot?.series, snapshot?.alertState, message]
				: message,
		]);
		if (host.dataset.renderKey === renderKey) return;
		host.dataset.renderKey = renderKey;
		host.replaceChildren();
		const chip = host.createDiv({ cls: `fd-metric fd-metric-${icon} is-${state}` });
		if (color) chip.style.setProperty("--fd-metric-color", color);
		if (snapshot?.alertState) chip.classList.add(`is-alert-${snapshot.alertState}`);
		if (link) {
			chip.classList.add("fd-metric-link");
			chip.setAttribute("role", "link");
			chip.setAttribute("tabindex", "0");
			chip.addEventListener("click", () => window.open(link, "_blank"));
			chip.addEventListener("keydown", (event) => {
				if (event.key !== "Enter" && event.key !== " ") return;
				event.preventDefault();
				window.open(link, "_blank");
			});
		}
		const iconEl = chip.createSpan({ cls: "fd-metric-icon" });
		if (state === "error") {
			setIcon(iconEl, icon);
		} else {
			setMetricIcon(iconEl, icon, metricIconFallback(icon));
		}

		const value = chip.createSpan({ cls: "fd-metric-value" });
		value.textContent = hasValue
			? formatMetricValue(
				snapshot?.value ?? null,
				query?.unit ?? "",
				query?.precision ?? -1,
				query?.compact ?? false,
			)
			: state === "loading" ? "..." : "!";
		chip.appendChild(value);

		if (snapshot?.alertState) {
			const alert = chip.createSpan({ cls: "fd-metric-alert" });
			alert.textContent = snapshot.alertState === "pending" ? "pending" : "alert";
		}

		const series = snapshot?.series;
		if (hasValue && series && series.length > 1) {
			const sparkline = document.createElementNS("http://www.w3.org/2000/svg", "svg");
			sparkline.setAttribute("class", "fd-metric-sparkline");
			sparkline.setAttribute("viewBox", "0 0 100 24");
			sparkline.setAttribute("preserveAspectRatio", "none");
			sparkline.setAttribute("aria-hidden", "true");
			const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
			line.setAttribute("points", sparklinePoints(series));
			sparkline.appendChild(line);
			chip.appendChild(sparkline);
		}

		const time = hasValue && snapshot ? new Date(snapshot.timestamp).toLocaleTimeString() : "";
		const alert = snapshot?.alertState ? ` - alert ${snapshot.alertState}` : "";
		if (state === "error" && message) {
			chip.title = message;
		} else if (state === "stale") {
			chip.title = `Stale ${propertyName}${time ? ` - last updated ${time}` : ""}${message ? ` (${message})` : ""}${alert}`;
		} else {
			chip.title = `Live ${propertyName}${time ? ` - ${time}` : ""}${alert}`;
		}
		host.appendChild(chip);
	}

	private tokenSecretId(): string {
		return this.settings.monitor.tokenSecretId.trim() || LEGACY_SECRET_TOKEN_ID;
	}

	private grafanaToken(): string {
		const token = this.app.secretStorage.getSecret(this.tokenSecretId());
		if (!token) {
			throw new Error("Set a Grafana token in the plugin settings");
		}
		return token;
	}

	private grafanaUrl(): string {
		const raw = this.settings.monitor.grafanaUrl.trim();
		if (!raw) {
			throw new Error("Set a Grafana URL in the plugin settings");
		}
		let parsed: URL;
		try {
			parsed = new URL(raw);
		} catch {
			throw new Error("Grafana URL is not a valid URL");
		}
		if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))) {
			throw new Error("Grafana URL must use HTTPS (plain HTTP is only allowed for localhost)");
		}
		if (parsed.username || parsed.password || parsed.search || parsed.hash) {
			throw new Error("Grafana URL cannot contain credentials, a query, or a fragment");
		}
		return raw.replace(/\/+$/, "");
	}

	private async grafanaRequest(method: string, path: string, body?: unknown): Promise<unknown> {
		const token = this.grafanaToken();
		const headers: Record<string, string> = {
			Accept: "application/json",
			Authorization: `Bearer ${token}`,
		};
		const options: Parameters<typeof requestUrl>[0] = {
			url: this.grafanaUrl() + path,
			method,
			headers,
			throw: false,
		};
		if (body !== undefined) {
			options.body = JSON.stringify(body);
			headers["Content-Type"] = "application/json";
		}
		const response = await withTimeout(requestUrl(options), REQUEST_TIMEOUT_MS);
		let data: unknown;
		try {
			const raw: unknown = response.json;
			data = typeof raw === "string" ? JSON.parse(raw) : raw;
		} catch {
			const text = typeof response.text === "string" ? response.text.trim().slice(0, 200) : "";
			throw new Error(
				`Grafana returned invalid JSON (HTTP ${response.status})${text ? `: ${text}` : ""}`,
			);
		}
		if (response.status < 200 || response.status >= 300) {
			const detail = data && typeof data === "object"
				? (data as Record<string, unknown>).message ?? (data as Record<string, unknown>).error
				: "";
			throw new Error(
				`Grafana returned HTTP ${response.status}${typeof detail === "string" && detail ? `: ${detail}` : ""}`,
			);
		}
		return data;
	}

	private async datasourceUid(selector: string | null): Promise<string> {
		const sources = await this.grafanaRequest("GET", "/api/datasources");
		if (!Array.isArray(sources)) throw new Error("Unexpected Grafana data source response");
		const prometheus = sources.filter(
			(source: { type?: string }) => source && source.type === "prometheus",
		) as Array<{ uid?: string; name?: string }>;
		const matches = selector
			? prometheus.filter((source) => source.uid === selector || source.name === selector)
			: prometheus;
		if (selector && matches.length !== 1) {
			throw new Error("Data source selector did not match exactly one Prometheus data source");
		}
		if (!selector && matches.length > 1) {
			throw new Error("Set a datasource property when more than one Prometheus data source exists");
		}
		if (matches.length === 0) throw new Error("No Prometheus data source found");
		const uid = matches[0].uid;
		if (!uid) throw new Error("Selected data source has no UID");
		return String(uid);
	}

	private async fetchMetric(target: MetricTarget, query: MetricQuery, force = false): Promise<MetricSnapshot> {
		const cacheKey = this.metricCacheKey(target, query);
		if (!force) {
			const cached = this.metricCache.get(cacheKey);
			if (cached && cached.expiresAt > Date.now()) return cached.data;
			const pending = this.metricPending.get(cacheKey);
			if (pending) return pending;
		}

		const request = this.withRequestSlot(async (): Promise<MetricSnapshot> => {
			const uid = await this.datasourceUid(target.datasource);
			const range = query.range;
			const queries = query.expressions.map((expression, index) => ({
				refId: String.fromCharCode(65 + index),
				expression: applyTemplateVariables(expression, target.variables),
			}));
			const body = {
				from: range ? `now-${range}` : "now-5m",
				to: "now",
				queries: queries.map((item) => ({
					refId: item.refId,
					datasource: { type: "prometheus", uid },
					expr: item.expression,
					instant: !range,
					range: Boolean(range),
					format: "time_series",
				})),
			};
			const payload = await this.grafanaRequest("POST", "/api/ds/query", body);
			const wrapper = payload as { results?: Record<string, unknown> } | null;
			const results = wrapper?.results && typeof wrapper.results === "object"
				? wrapper.results
				: payload && typeof payload === "object"
					? payload as Record<string, unknown>
					: {};
			const values: Array<number | null> = [];
			const seriesList: number[][] = [];
			for (const item of queries) {
				const resultValues = numberValues(results[item.refId], Boolean(range));
				if (Array.isArray(resultValues)) {
					seriesList.push(resultValues);
					values.push(resultValues[resultValues.length - 1] ?? null);
				} else {
					values.push(resultValues);
				}
			}
			const numericValues = values.filter(
				(value): value is number => value !== null && Number.isFinite(value),
			);
			const series = range ? aggregateSeries(seriesList, query.aggregation) : undefined;
			const snapshot: MetricSnapshot = {
				value: range
					? series?.[series.length - 1] ?? null
					: aggregateNumbers(numericValues, query.aggregation),
				timestamp: new Date().toISOString(),
			};
			if (series) snapshot.series = series;
			if (this.settings.monitor.showAlertState) {
				snapshot.alertState = await this.alertStateFor(
					applyTemplateVariables(query.expressions[0], target.variables),
				);
			}
			this.metricCache.set(cacheKey, {
				data: snapshot,
				expiresAt: Date.now() + this.metricRefreshSeconds(target) * 1000,
			});
			return snapshot;
		}).finally(() => {
			this.metricPending.delete(cacheKey);
		});
		this.metricPending.set(cacheKey, request);
		return request;
	}

}

class MetricStyleModal extends Modal {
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


class SettingsImportModal extends Modal {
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

class GrafanaMetricsSettingTab extends PluginSettingTab {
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
		if (key === "folderOverrides") return JSON.stringify(this.plugin.settings.folderOverrides, null, 2);
		return undefined;
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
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
	}
}
