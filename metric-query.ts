export const DATASOURCE_PATTERN = /^[\x20-\x7E]+$/;
export const EXPRESSION_SEPARATOR = ";;";

const PROMQL_PREFIX = "promql:";
const MAX_QUERY_LENGTH = 2000;
const RANGE_OPTION = "range";
const RANGE_PATTERN = /^\d+(?:ms|[smhdwy])(?:\d+(?:ms|[smhdwy]))*$/;
const MAX_EXPRESSIONS = 8;
const AGGREGATIONS = ["sum", "max", "min", "avg"] as const;

export interface MetricQuery {
	expressions: string[];
	unit: string;
	range: string;
	aggregation: string;
	precision: number;
	compact: boolean;
}

// Split the optional |unit options without breaking pipes inside PromQL
// strings (for example regex alternation) or comments.
export function splitMetricSpec(spec: string): string[] {
	const parts: string[] = [];
	let start = 0;
	let quote = "";
	let comment = false;
	for (let index = 0; index < spec.length; index += 1) {
		const char = spec[index];
		if (comment) {
			if (char === "\n") comment = false;
			continue;
		}
		if (quote) {
			if (quote !== "`" && char === "\\") {
				index += 1;
			} else if (char === quote) {
				quote = "";
			}
			continue;
		}
		if (char === '"' || char === "'" || char === "`") {
			quote = char;
		} else if (char === "#") {
			comment = true;
		} else if (char === "|") {
			parts.push(spec.slice(start, index));
			start = index + 1;
		}
	}
	parts.push(spec.slice(start));
	return parts;
}

function splitExpressions(spec: string): string[] {
	const expressions: string[] = [];
	let start = 0;
	let quote = "";
	let comment = false;
	for (let index = 0; index < spec.length; index += 1) {
		const char = spec[index];
		if (comment) {
			if (char === "\n") comment = false;
			continue;
		}
		if (quote) {
			if (quote !== "`" && char === "\\") index += 1;
			else if (char === quote) quote = "";
			continue;
		}
		if (char === '"' || char === "'" || char === "`") {
			quote = char;
		} else if (char === "#") {
			comment = true;
		} else if (spec.startsWith(EXPRESSION_SEPARATOR, index)) {
			expressions.push(spec.slice(start, index).trim());
			index += EXPRESSION_SEPARATOR.length - 1;
			start = index + 1;
		}
	}
	expressions.push(spec.slice(start).trim());
	return expressions.filter(Boolean);
}

export function matchMetricQuery(value: string): MetricQuery | null {
	const raw = value.trim();
	if (!raw.toLocaleLowerCase().startsWith(PROMQL_PREFIX)) return null;
	const spec = raw.slice(PROMQL_PREFIX.length);
	const parts = splitMetricSpec(spec);
	const expressions = splitExpressions(parts[0]);
	if (expressions.length === 0 || expressions.length > MAX_EXPRESSIONS) return null;
	let unit = "";
	let range = "";
	let aggregation = "avg";
	let precision = -1;
	let compact = false;
	for (const part of parts.slice(1)) {
		const option = part.trim();
		if (!option) continue;
		const separator = option.indexOf("=");
		if (separator >= 0) {
			const key = option.slice(0, separator).trim().toLocaleLowerCase();
			const optionValue = option.slice(separator + 1).trim();
			if (key === RANGE_OPTION) {
				if (!RANGE_PATTERN.test(optionValue)) return null;
				range = optionValue;
			} else if (key === "agg" || key === "aggregation") {
				if (!(AGGREGATIONS as readonly string[]).includes(optionValue)) return null;
				aggregation = optionValue;
			} else if (key === "precision" || key === "decimals") {
				const parsed = Number(optionValue);
				if (!Number.isInteger(parsed) || parsed < 0 || parsed > 6) return null;
				precision = parsed;
			} else if (key === "compact") {
				compact = optionValue === "true" || optionValue === "1";
			}
			continue;
		}
		if (!unit) unit = option;
	}
	let totalLength = 0;
	for (const expression of expressions) {
		totalLength += expression.length;
		if (!expression || !DATASOURCE_PATTERN.test(expression)) return null;
	}
	if (totalLength > MAX_QUERY_LENGTH) return null;
	if (unit.length > 12 || (unit && !DATASOURCE_PATTERN.test(unit))) return null;
	return { expressions, unit, range, aggregation, precision, compact };
}
