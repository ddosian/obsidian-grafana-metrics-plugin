import { parseNumber } from "./format";

export const REQUEST_TIMEOUT_MS = 15000;

export function isLoopbackHost(hostname: string): boolean {
	const host = hostname.toLowerCase();
	return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = window.setTimeout(
			() => reject(new Error(`Request timed out after ${ms / 1000}s`)),
			ms,
		);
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

interface GrafanaFrameResult {
	frames?: Array<{
		schema?: { fields?: Array<{ type?: string }> };
		data?: { values?: unknown[] };
	}>;
}

export function numberValues(
	result: unknown,
	rangeQuery = false,
): number[] | number | null {
	const frames = (result as GrafanaFrameResult | undefined)?.frames?.[0];
	const fields = frames?.schema?.fields ?? [];
	const values = frames?.data?.values ?? [];
	for (let index = 0; index < fields.length; index += 1) {
		if (!fields[index] || fields[index].type !== "number") continue;
		const field = values[index];
		return Array.isArray(field)
			? rangeQuery
				? field.map((value) => parseNumber(value)).filter((value): value is number => value !== null)
				: field.length > 0
					? parseNumber(field[0])
					: null
			: rangeQuery
				? []
				: null;
	}
	return rangeQuery ? [] : null;
}
