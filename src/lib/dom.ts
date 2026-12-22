import { setIcon } from "obsidian";

export function findKey(
	object: Record<string, unknown>,
	requestedKey: string,
): string | undefined {
	if (Object.prototype.hasOwnProperty.call(object, requestedKey)) return requestedKey;
	const normalized = requestedKey.toLocaleLowerCase();
	return Object.keys(object).find((key) => key.toLocaleLowerCase() === normalized);
}

export function displayValue(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (Array.isArray(value)) return value.length > 0 ? String(value[0]) : "";
	if (typeof value === "object") return JSON.stringify(value);
	if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
		return String(value);
	}
	return JSON.stringify(value) ?? "";
}

export function setMetricIcon(
	element: HTMLElement,
	primary: string,
	fallback: string,
): void {
	setIcon(element, primary);
	const svg = element.querySelector("svg");
	if (!svg || svg.childElementCount === 0) {
		element.replaceChildren();
		setIcon(element, fallback);
	}
}
