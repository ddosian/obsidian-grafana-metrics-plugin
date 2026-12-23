import {
	MarkdownView,
	Menu,
	Notice,
	Platform,
	Plugin,
	requestUrl,
	TFile,
	setIcon,
} from "obsidian";
import { displayValue, findKey, setMetricIcon } from "./lib/dom";
import {
	aggregateNumbers,
	aggregateSeries,
	formatMetricValue,
	sparklinePoints,
} from "./lib/format";
import {
	isLoopbackHost,
	numberValues,
	REQUEST_TIMEOUT_MS,
	withTimeout,
} from "./lib/grafana";
import {
	applyTemplateVariables,
	DATASOURCE_PATTERN,
	EXPRESSION_SEPARATOR,
	matchMetricQuery,
	validateExpressionStructure,
	type MetricQuery,
} from "./lib/metric-query";
import {
	hasMetricStyle,
	normalizeMetricStyle,
	normalizeMetricStyles,
	type MetricStyle,
} from "./lib/metric-style";
import { LEGACY_SECRET_TOKEN_ID, recoverTokenSecretId } from "./lib/token-secret";
import {
	BUILTIN_SKILLS,
	CREDENTIALS_IGNORE_CONTENT,
	credentialsFilePath,
	credentialsFolderPath,
	credentialsIgnorePath,
	normalizeSkillsPath,
	planSkillSync,
	renderCredentialsEnv,
	skillFilePath,
	skillSyncKey,
	type SkillSyncPlan,
} from "./lib/skills";
import {
	DEFAULT_MONITOR_REFRESH,
	defaultMonitorSettings,
	defaultSkillSettings,
	normalizeFolderOverrides,
	normalizeMonitorSettings,
	normalizeSkillSettings,
	type FolderOverride,
	type GrafanaMetricsSettings,
} from "./settings";
import {
	DATASOURCE_PROPERTY_NAME,
	INLINE_METRIC_STYLE,
	MAX_CONCURRENT_REQUESTS,
	REFRESH_PROPERTY_NAMES,
	type BasesTableView,
	type GrafanaAlertRule,
	type MetricSnapshot,
	type MetricTarget,
} from "./types";
import { createInlineMetricExtension } from "./ui/live-preview";
import { MetricStyleModal } from "./ui/metric-style-modal";
import { GrafanaMetricsSettingTab } from "./ui/settings-tab";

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

export default class GrafanaMetricsPlugin extends Plugin {
	settings: GrafanaMetricsSettings = {
		monitor: defaultMonitorSettings(),
		skills: defaultSkillSettings(),
		metricStyles: Object.create(null) as Record<string, MetricStyle>,
		folderOverrides: Object.create(null) as Record<string, FolderOverride>,
	};
	private skillsSyncedKey = "";
	private refreshTimer: number | null = null;
	private mutationObserver: MutationObserver | null = null;
	private metricRefreshTimer: number | null = null;
	private metricCache = new Map<string, { data: MetricSnapshot; expiresAt: number }>();
	private metricPending = new Map<string, Promise<MetricSnapshot>>();
	private activeRequests = 0;
	private requestQueue: Array<() => void> = [];
	private alertRulesCache: { rules: GrafanaAlertRule[]; expiresAt: number } | null = null;
	private validationCache = new Map<string, { error: string; expiresAt: number }>();

	async onload(): Promise<void> {
		await this.loadSettings();
		await this.syncSkills();
		this.addSettingTab(new GrafanaMetricsSettingTab(this.app, this));

		this.startMetricTimer();
		this.registerMarkdownPostProcessor((el, ctx) => {
			this.renderInlineMetricsInPreview(el, ctx.sourcePath);
		});
		for (const language of ["metric", "promql-metric"]) {
			this.registerMarkdownCodeBlockProcessor(language, (source, el, ctx) => {
				this.renderInlineMetricBlock(el, ctx.sourcePath, source);
			});
		}
		this.registerEditorExtension(createInlineMetricExtension(this));
		this.addCommand({
			id: "refresh-metrics",
			name: "Refresh metrics",
			callback: () => this.refreshAllMetrics(),
		});

		this.registerDomEvent(
			activeDocument,
			"contextmenu",
			(event) => {
				const target = event.target;
				if (!(target instanceof Element)) return;
				const propertyEl = target.closest<HTMLElement>(".metadata-property[data-property-key]");
				const propertyName = propertyEl?.dataset.propertyKey?.trim();
				if (propertyEl && propertyName) {
					const file = this.getFileForElement(propertyEl);
					const value = file ? this.getPropertyValue(file, propertyName) : "";
					if (file && this.metricQuery(file, propertyName, value)) {
						event.preventDefault();
						event.stopPropagation();
						this.openMetricContextMenu(event, propertyName);
						return;
					}
				}
				const metricHost = target.closest<HTMLElement>(".fd-metric-host[data-metric-property]");
				const styleKey = metricHost?.dataset.metricProperty?.trim();
				if (!metricHost || !styleKey) return;
				event.preventDefault();
				event.stopPropagation();
				this.openMetricContextMenu(event, styleKey);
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
		activeDocument.querySelectorAll<HTMLElement>(".fd-inline-metric[data-metric-raw]").forEach((el) => {
			// The editor removes its own widgets when the extension unloads.
			if (el.closest(".cm-editor")) return;
			const code = document.createElement("code");
			code.textContent = el.dataset.metricRaw ?? "";
			el.replaceWith(code);
		});
	}

	async loadSettings(): Promise<void> {
		const saved = (await this.loadData()) as Partial<GrafanaMetricsSettings> | null;
		this.settings = {
			monitor: normalizeMonitorSettings(saved?.monitor),
			skills: normalizeSkillSettings(saved?.skills),
			metricStyles: normalizeMetricStyles(saved?.metricStyles),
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
		this.validationCache.clear();
		this.startMetricTimer();
		await this.saveData(this.settings);
		await this.syncSkills();
		this.refreshMetrics();
	}

	// The built-in skills are copied into the vault so other agents can read
	// them. Files whose content differs are rewritten, and disabling the
	// feature removes them again.
	async syncSkills(): Promise<void> {
		const basePath = normalizeSkillsPath(this.settings.skills.path);
		const key = skillSyncKey({
			enabled: this.settings.skills.enabled,
			shareCredentials: this.settings.skills.shareCredentials,
			basePath,
			grafanaUrl: this.settings.monitor.grafanaUrl,
			tokenSecretId: this.settings.monitor.tokenSecretId,
			token: this.settings.skills.shareCredentials ? this.grafanaTokenOrEmpty() : "",
		});
		if (key === this.skillsSyncedKey) return;
		const existing: Record<string, string | null> = {};
		for (const skill of BUILTIN_SKILLS) {
			existing[skill.name] = await this.readSkillFile(skillFilePath(basePath, skill.name));
		}
		try {
			await this.applySkillPlan(planSkillSync(this.settings.skills.enabled, basePath, existing));
			await this.syncCredentialsFile(basePath);
			this.skillsSyncedKey = key;
		} catch (error) {
			this.skillsSyncedKey = "";
			const message = error instanceof Error ? error.message : "unknown error";
			new Notice(`Grafana Metrics could not update skills: ${message}`, 10000);
		}
	}

	private grafanaTokenOrEmpty(): string {
		try {
			return this.grafanaToken();
		} catch {
			return "";
		}
	}

	// Sharing credentials is opt-in: the token is written in plain text next to
	// the skills so local agents can source it instead of asking the user.
	private async syncCredentialsFile(basePath: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		const path = credentialsFilePath(basePath);
		const content = this.settings.skills.shareCredentials
			? renderCredentialsEnv(this.settings.monitor.grafanaUrl, this.grafanaTokenOrEmpty())
			: "";
		const current = await this.readSkillFile(path);
		if (!content) {
			if (current !== null) await adapter.remove(path);
			const ignorePath = credentialsIgnorePath(basePath);
			if ((await this.readSkillFile(ignorePath)) === CREDENTIALS_IGNORE_CONTENT) {
				await adapter.remove(ignorePath);
			}
			const folder = credentialsFolderPath(basePath);
			if (await adapter.exists(folder)) {
				try {
					await adapter.rmdir(folder, false);
				} catch {
					// Keep the folder if anything else was put in it.
				}
			}
			return;
		}
		if (current === content) return;
		await this.ensureFolder(credentialsFolderPath(basePath));
		const ignorePath = credentialsIgnorePath(basePath);
		if ((await this.readSkillFile(ignorePath)) !== CREDENTIALS_IGNORE_CONTENT) {
			await adapter.write(ignorePath, CREDENTIALS_IGNORE_CONTENT);
		}
		await adapter.write(path, content);
	}

	async removeSkills(basePath: string): Promise<void> {
		const base = normalizeSkillsPath(basePath);
		const existing: Record<string, string | null> = {};
		for (const skill of BUILTIN_SKILLS) {
			existing[skill.name] = await this.readSkillFile(skillFilePath(base, skill.name));
		}
		try {
			await this.applySkillPlan(planSkillSync(false, base, existing));
			const adapter = this.app.vault.adapter;
			for (const path of [credentialsFilePath(base), credentialsIgnorePath(base)]) {
				if (await adapter.exists(path)) await adapter.remove(path);
			}
		} catch {
			// Removing old copies is best effort; the new location is what matters.
		}
	}

	private async readSkillFile(path: string): Promise<string | null> {
		const adapter = this.app.vault.adapter;
		try {
			if (!(await adapter.exists(path))) return null;
			return await adapter.read(path);
		} catch {
			return null;
		}
	}

	private async ensureFolder(path: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		let current = "";
		for (const segment of path.split("/").filter(Boolean)) {
			current = current ? `${current}/${segment}` : segment;
			if (!(await adapter.exists(current))) await adapter.mkdir(current);
		}
	}

	private async applySkillPlan(plan: SkillSyncPlan): Promise<void> {
		const adapter = this.app.vault.adapter;
		for (const write of plan.writes) {
			await this.ensureFolder(write.dir);
			await adapter.write(write.path, write.content);
		}
		for (const remove of plan.removes) {
			if (await adapter.exists(remove.path)) await adapter.remove(remove.path);
			if (!(await adapter.exists(remove.dir))) continue;
			try {
				await adapter.rmdir(remove.dir, false);
			} catch {
				// Keep folders that contain other files.
			}
		}
	}

	exportSettings(): void {
		const data = JSON.stringify({
			monitor: this.settings.monitor,
			skills: this.settings.skills,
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
		this.settings.monitor = normalizeMonitorSettings(parsed.monitor);
		this.settings.skills = normalizeSkillSettings(parsed.skills);
		this.settings.metricStyles = normalizeMetricStyles(parsed.metricStyles);
		this.settings.folderOverrides = normalizeFolderOverrides(parsed.folderOverrides);
		await this.saveSettings();
		new Notice("Grafana Metrics settings imported.");
	}

	async resetSettings(): Promise<void> {
		this.settings.monitor = defaultMonitorSettings();
		this.settings.skills = defaultSkillSettings();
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

	private async validateExpression(uid: string, expression: string): Promise<void> {
		const structureError = validateExpressionStructure(expression);
		if (structureError) throw new Error(`Invalid PromQL: ${structureError}`);
		const cacheKey = `${uid}\n${expression}`;
		const cached = this.validationCache.get(cacheKey);
		if (cached && cached.expiresAt > Date.now()) {
			if (cached.error) throw new Error(cached.error);
			return;
		}
		let error = "";
		try {
			await this.grafanaRequest(
				"GET",
				`/api/datasources/proxy/uid/${encodeURIComponent(uid)}/api/v1/format_query?query=${encodeURIComponent(expression)}`,
			);
		} catch (validationError) {
			const message = validationError instanceof Error
				? validationError.message
				: "PromQL validation failed";
			// Validation is best effort: only a 400 means Prometheus rejected the
			// expression. Missing endpoints, URL limits, and network errors fall back
			// to Grafana's own error when the query runs.
			if (/HTTP 400/.test(message)) error = `Invalid PromQL: ${message}`;
		}
		this.validationCache.set(cacheKey, {
			error,
			expiresAt: Date.now() + this.metricRefreshSeconds() * 1000,
		});
		if (error) throw new Error(error);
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
			const metricQuery = file ? this.metricQuery(file, propertyKey, rawValue) : null;
			if (metricQuery) {
				if (file) this.renderMetric(valueEl, file, propertyKey, metricQuery);
				else this.renderUnavailableMetric(valueEl, "Open a note to view live metrics.");
				return;
			}
			valueEl.classList.remove("fd-has-metric");
			valueEl.querySelector(":scope > .fd-metric-host")?.remove();
		});
		this.refreshBaseMetrics();
		this.refreshMetricWidgets();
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
				const metricQuery = file && propertyName
					? this.metricQuery(file, propertyName, rawValue)
					: null;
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

	private metricOptions(file: TFile, propertyName?: string): string {
		const frontmatter =
			this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
		const names = ["promql-options", "metric-options"];
		if (propertyName) names.push(`${propertyName}-options`);
		return names
			.map((name) => {
				const key = findKey(frontmatter, name);
				return key ? displayValue(frontmatter[key]).trim() : "";
			})
			.filter(Boolean)
			.join("|");
	}

	private metricQuery(file: TFile, propertyName: string, rawValue: string): MetricQuery | null {
		return matchMetricQuery(rawValue, this.metricOptions(file, propertyName));
	}

	private metricQueryForSpec(file: TFile, spec: string): MetricQuery | null {
		return matchMetricQuery(spec, this.metricOptions(file));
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
			const spec = host.dataset.metricSpec ?? "";
			const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
			const query = file instanceof TFile
				? spec
					? this.metricQueryForSpec(file, spec)
					: property
						? this.metricQuery(file, property, this.getPropertyValue(file, property))
						: null
				: null;
			if (!query || !(file instanceof TFile)) {
				valueEl.classList.remove("fd-has-metric");
				host.remove();
				return;
			}
			this.renderMetric(valueEl, file, property, query, spec);
		});
	}

	private renderInlineMetricsInPreview(el: HTMLElement, sourcePath: string): void {
		const file = this.app.vault.getAbstractFileByPath(sourcePath);
		if (!(file instanceof TFile)) return;
		el.querySelectorAll("code").forEach((code) => {
			if (code.closest("pre")) return;
			const spec = code.textContent?.trim() ?? "";
			if (!this.metricQueryForSpec(file, spec)) return;
			const wrapper = el.createSpan({ cls: "fd-inline-metric" });
			code.replaceWith(wrapper);
			this.renderInlineMetric(wrapper, file, spec);
		});
	}

	private renderInlineMetricBlock(el: HTMLElement, sourcePath: string, source: string): void {
		const spec = source.trim();
		const file = this.app.vault.getAbstractFileByPath(sourcePath);
		if (file instanceof TFile && this.metricQueryForSpec(file, spec)) {
			el.addClass("fd-metric-block");
			this.renderInlineMetric(el, file, spec);
			return;
		}
		// Not a metric spec: keep the block readable instead of leaving it empty.
		const pre = el.createEl("pre");
		const code = pre.createEl("code");
		code.textContent = source;
		el.replaceChildren(pre);
	}

	// Used by the Markdown post processor, the code block processors, and the
	// live preview editor extension.
	renderInlineMetric(wrapper: HTMLElement, file: TFile, spec: string): void {
		const query = this.metricQueryForSpec(file, spec);
		if (!query) return;
		wrapper.dataset.metricRaw = spec;
		this.renderMetric(wrapper, file, INLINE_METRIC_STYLE, query, spec);
	}

	private renderUnavailableMetric(valueEl: HTMLElement, message: string): void {
		valueEl.classList.add("fd-has-metric");
		let host = valueEl.querySelector<HTMLElement>(":scope > .fd-metric-host");
		if (!host) {
			host = valueEl.createDiv({ cls: "fd-metric-host" });
		}
		this.paintMetric(host, "metric", null, null, "error", message);
	}

	private renderMetric(valueEl: HTMLElement, file: TFile, propertyName: string, query: MetricQuery, spec = ""): void {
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
		if (spec) host.dataset.metricSpec = spec;
		else delete host.dataset.metricSpec;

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
			for (const item of queries) await this.validateExpression(uid, item.expression);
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
