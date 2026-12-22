export const DATASOURCE_PATTERN = /^[\x20-\x7E]+$/;
export const EXPRESSION_SEPARATOR = ";;";

const PROMQL_PREFIX = "promql:";
const RANGE_OPTION = "range";
const RANGE_PATTERN = /^\d+(?:ms|[smhdwy])(?:\d+(?:ms|[smhdwy]))*$/;
const MAX_EXPRESSIONS = 26;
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

export function validateExpressionStructure(expression: string): string | null {
	const stack: string[] = [];
	const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
	let quote = "";
	let comment = false;
	for (let index = 0; index < expression.length; index += 1) {
		const char = expression[index];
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
		} else if (char === "(" || char === "[" || char === "{") {
			stack.push(char);
		} else if (char === ")" || char === "]" || char === "}") {
			if (stack.pop() !== pairs[char]) return `unexpected '${char}'`;
		} else if (char === "\u0000") {
			return "contains a NUL character";
		}
	}
	if (quote) return `unterminated ${quote === "`" ? "raw string" : "string"}`;
	if (stack.length > 0) return `unclosed '${stack[stack.length - 1]}'`;
	return null;
}

export function applyTemplateVariables(
	expression: string,
	variables: Record<string, string>,
): string {
	let result = "";
	let quote = "";
	let comment = false;
	const lookup = (name: string): string | undefined =>
		variables[name] ?? variables[name.toLocaleLowerCase()];
	for (let index = 0; index < expression.length; index += 1) {
		const char = expression[index];
		if (comment) {
			result += char;
			if (char === "\n") comment = false;
			continue;
		}
		if (quote) {
			if (quote !== "`" && char === "\\") {
				result += char;
				if (index + 1 < expression.length) result += expression[index + 1];
				index += 1;
				continue;
			}
			if (char === quote) quote = "";
		} else if (char === '"' || char === "'" || char === "`") {
			quote = char;
			result += char;
			continue;
		} else if (char === "#") {
			comment = true;
			result += char;
			continue;
		}
		if (char === "$") {
			if (expression[index + 1] === "$") {
				result += "$";
				index += 1;
				continue;
			}
			if (expression[index + 1] === "{") {
				const end = expression.indexOf("}", index + 2);
				if (end >= 0) {
					const name = expression.slice(index + 2, end);
					const value = lookup(name);
					if (value !== undefined) {
						result += value;
						index = end;
						continue;
					}
				}
			}
			const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(expression.slice(index + 1));
			if (match) {
				const value = lookup(match[0]);
				if (value !== undefined) {
					result += value;
					index += match[0].length;
					continue;
				}
			}
		}
		result += char;
	}
	return result;
}

export function matchMetricQuery(value: string, extraOptions = ""): MetricQuery | null {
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
	const optionParts = [...parts.slice(1), ...splitMetricSpec(extraOptions)];
	for (const part of optionParts) {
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
			} else if (key === "unit") {
				unit = optionValue;
			}
			continue;
		}
		if (!unit) unit = option;
	}
	for (const expression of expressions) {
		if (!expression) return null;
	}
	if (unit.length > 12 || (unit && !DATASOURCE_PATTERN.test(unit))) return null;
	return { expressions, unit, range, aggregation, precision, compact };
}
