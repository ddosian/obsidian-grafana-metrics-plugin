export function formatUptime(seconds: number): string {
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

export function formatBytes(value: number): string {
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

export function formatMetricValue(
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

export function sparklinePoints(values: number[]): string {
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

export function aggregateNumbers(values: number[], aggregation: string): number | null {
	if (values.length === 0) return null;
	if (aggregation === "max") return Math.max(...values);
	if (aggregation === "min") return Math.min(...values);
	const sum = values.reduce((total, value) => total + value, 0);
	return aggregation === "avg" ? sum / values.length : sum;
}

export function aggregateSeries(series: number[][], aggregation: string): number[] {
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

export function parseNumber(value: unknown): number | null {
	if (value === null || value === undefined || typeof value === "boolean" || value === "") {
		return null;
	}
	const number = Number(value);
	return Number.isFinite(number) ? number : null;
}
