export const METRIC_FENCE_LANGUAGES = ["metric", "promql-metric"] as const;
export const METRIC_SPEC_PREFIX = "promql:";

export interface InlineMetricBlock {
	kind: "inline" | "fenced";
	spec: string;
	from: number;
	to: number;
}

interface Line {
	text: string;
	start: number;
	end: number;
}

interface FenceRange {
	from: number;
	to: number;
}

interface OpenFence {
	char: string;
	length: number;
	language: string;
	start: number;
	contentStart: number;
}

function splitLines(text: string): Line[] {
	const lines: Line[] = [];
	let start = 0;
	while (start <= text.length) {
		const newline = text.indexOf("\n", start);
		const end = newline < 0 ? text.length : newline;
		lines.push({
			// Strip the CR of CRLF so fence patterns only see the line content.
			text: text.slice(start, end).replace(/\r$/, ""),
			start,
			end,
		});
		if (newline < 0) break;
		start = newline + 1;
	}
	return lines;
}

function isMetricSpec(value: string): boolean {
	return value.trim().toLocaleLowerCase().startsWith(METRIC_SPEC_PREFIX);
}

// Follow CommonMark's code span normalization: line endings become spaces and
// one surrounding space is stripped when both sides have one.
export function normalizeCodeSpan(content: string): string {
	const value = content.replace(/\r\n?/g, "\n");
	if (
		value.length >= 2 &&
		value.startsWith(" ") &&
		value.endsWith(" ") &&
		value.trim() !== ""
	) {
		return value.slice(1, -1);
	}
	return value;
}

function fenceEndAt(ranges: FenceRange[], position: number): number {
	let low = 0;
	let high = ranges.length - 1;
	while (low <= high) {
		const middle = (low + high) >> 1;
		const range = ranges[middle];
		if (position < range.from) high = middle - 1;
		else if (position >= range.to) low = middle + 1;
		else return range.to;
	}
	return -1;
}

function atBlankLine(text: string, position: number): boolean {
	if (text[position] !== "\n") return false;
	let index = position + 1;
	while (index < text.length && (text[index] === " " || text[index] === "\t")) index += 1;
	return text[index] === "\n" || (text[index] === "\r" && text[index + 1] === "\n");
}

/**
 * Find metric specs in Markdown source: inline code spans and fenced code
 * blocks whose language is `metric` or `promql-metric`.
 *
 * Returned ranges cover the syntax markers (backticks or the whole fenced
 * block) so they can be replaced by an editor widget.
 */
export function collectInlineMetricBlocks(text: string): InlineMetricBlock[] {
	const blocks: InlineMetricBlock[] = [];
	const fenceRanges: FenceRange[] = [];
	let open: OpenFence | null = null;

	for (const line of splitLines(text)) {
		if (open) {
			const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line.text);
			if (
				closing &&
				closing[1][0] === open.char &&
				closing[1].length >= open.length
			) {
				fenceRanges.push({ from: open.start, to: line.end });
				if ((METRIC_FENCE_LANGUAGES as readonly string[]).includes(open.language)) {
					const spec = text.slice(open.contentStart, line.start).trim();
					if (isMetricSpec(spec)) {
						blocks.push({ kind: "fenced", spec, from: open.start, to: line.end });
					}
				}
				open = null;
			}
			continue;
		}
		const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.text);
		if (!opening) continue;
		const marker = opening[1];
		const info = opening[2].trim();
		// A backtick fence's info string may not contain backticks.
		if (marker[0] === "`" && info.includes("`")) continue;
		open = {
			char: marker[0],
			length: marker.length,
			language: info.split(/\s+/)[0]?.toLocaleLowerCase() ?? "",
			start: line.start,
			contentStart: line.end < text.length ? line.end + 1 : text.length,
		};
	}
	// Everything after an unclosed fence is still a code block, so keep it out
	// of the inline scan even though it has no closing marker to render.
	if (open) fenceRanges.push({ from: open.start, to: text.length });

	let index = 0;
	while (index < text.length) {
		const fenceEnd = fenceEndAt(fenceRanges, index);
		if (fenceEnd >= 0) {
			index = fenceEnd;
			continue;
		}
		if (text[index] === "\\" && index + 1 < text.length) {
			index += 2;
			continue;
		}
		if (text[index] !== "`") {
			index += 1;
			continue;
		}
		let run = 1;
		while (text[index + run] === "`") run += 1;
		const contentStart = index + run;
		let search = contentStart;
		let closing = -1;
		while (search < text.length) {
			const fence = fenceEndAt(fenceRanges, search);
			if (fence >= 0) {
				search = fence;
				continue;
			}
			if (atBlankLine(text, search)) break;
			if (text[search] !== "`") {
				search += 1;
				continue;
			}
			let closeRun = 1;
			while (text[search + closeRun] === "`") closeRun += 1;
			if (closeRun === run) {
				closing = search;
				break;
			}
			search += closeRun;
		}
		if (closing < 0) {
			index = contentStart;
			continue;
		}
		const content = normalizeCodeSpan(text.slice(contentStart, closing));
		if (isMetricSpec(content)) {
			blocks.push({ kind: "inline", spec: content.trim(), from: index, to: closing + run });
		}
		index = closing + run;
	}

	blocks.sort((a, b) => a.from - b.from);
	return blocks;
}
