export interface MetricThreshold {
	at: number;
	color: string;
}

export interface MetricStyle {
	icon: string;
	color: string;
	thresholds: MetricThreshold[];
}

export function normalizeMetricStyle(raw: Partial<MetricStyle> | undefined): MetricStyle {
	const hex = (value: unknown): string => {
		const text = typeof value === "string" ? value.trim().toLowerCase() : "";
		return /^#[0-9a-f]{6}$/.test(text) ? text : "";
	};
	const limit = (value: unknown): number | null => {
		if (value === null || value === undefined || value === "") return null;
		const number = Number(value);
		return Number.isFinite(number) ? number : null;
	};
	const icon = typeof raw?.icon === "string" ? raw.icon.trim().toLowerCase() : "";
	const legacy = raw as (Partial<MetricStyle> & Record<string, unknown>) | undefined;
	const thresholds: MetricThreshold[] = [];
	const saved = legacy?.thresholds;
	if (Array.isArray(saved)) {
		for (const entry of saved as unknown as Array<Record<string, unknown>>) {
			const at = limit(entry?.at);
			const color = hex(entry?.color);
			if (at !== null && color) thresholds.push({ at, color });
		}
	} else if (legacy) {
		const warnAt = limit(legacy.warnAt);
		const critAt = limit(legacy.critAt);
		if (warnAt !== null) thresholds.push({ at: warnAt, color: hex(legacy.warnColor) || "#f9e2af" });
		if (critAt !== null) thresholds.push({ at: critAt, color: hex(legacy.critColor) || "#f38ba8" });
	}
	thresholds.sort((a, b) => a.at - b.at);
	return {
		icon: /^[a-z0-9-]{1,40}$/.test(icon) ? icon : "",
		color: hex(raw?.color),
		thresholds,
	};
}

export function hasMetricStyle(style: MetricStyle): boolean {
	return Boolean(style.icon || style.color || style.thresholds.length > 0);
}

export function normalizeMetricStyles(raw: unknown): Record<string, MetricStyle> {
	const styles = Object.create(null) as Record<string, MetricStyle>;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return styles;
	for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
		const key = name.trim().toLocaleLowerCase();
		if (!key || !value || typeof value !== "object") continue;
		const normalized = normalizeMetricStyle(value as Partial<MetricStyle>);
		if (hasMetricStyle(normalized)) styles[key] = normalized;
	}
	return styles;
}
