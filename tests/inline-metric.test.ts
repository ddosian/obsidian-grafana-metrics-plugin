import assert from "node:assert/strict";
import test from "node:test";
import {
	collectInlineMetricBlocks,
	normalizeCodeSpan,
} from "../src/lib/inline-metric";

function specs(text: string): string[] {
	return collectInlineMetricBlocks(text).map((block) => block.spec);
}

test("finds an inline metric code span", () => {
	const text = 'CPU: `promql:100 - avg(rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100|%` now';
	const blocks = collectInlineMetricBlocks(text);
	assert.equal(blocks.length, 1);
	assert.equal(blocks[0].kind, "inline");
	assert.equal(blocks[0].spec, 'promql:100 - avg(rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100|%');
	assert.equal(text.slice(blocks[0].from, blocks[0].to), `\`${blocks[0].spec}\``);
});

test("keeps pipes inside PromQL strings", () => {
	assert.deepEqual(specs('`promql:up{job=~"api|web"}|%`'), ['promql:up{job=~"api|web"}|%']);
});

test("finds fenced metric blocks and records the whole block range", () => {
	const text = [
		"before",
		"```metric",
		'promql:up{job="api"}|range=1h',
		"```",
		"after",
	].join("\n");
	const blocks = collectInlineMetricBlocks(text);
	assert.equal(blocks.length, 1);
	assert.equal(blocks[0].kind, "fenced");
	assert.equal(blocks[0].spec, 'promql:up{job="api"}|range=1h');
	assert.equal(text.slice(blocks[0].from, blocks[0].to), "```metric\npromql:up{job=\"api\"}|range=1h\n```");
});

test("supports promql-metric fences and tilde fences", () => {
	assert.deepEqual(specs("```promql-metric\npromql:up\n```"), ["promql:up"]);
	assert.deepEqual(specs("~~~metric\npromql:up|%\n~~~"), ["promql:up|%"]);
});

test("ignores non-metric code", () => {
	assert.deepEqual(specs("`up{job=\"api\"}` and ```js\npromql:up\n```"), []);
	assert.deepEqual(specs("```metric\nnot-a-metric\n```"), []);
});

test("ignores escaped backticks", () => {
	assert.deepEqual(specs("\\`promql:up\\`"), []);
	assert.deepEqual(specs("\\\\`promql:up`"), ["promql:up"]);
});

test("matches multi-backtick spans that contain single backticks", () => {
	assert.deepEqual(specs('``promql:up{job="a`b"}``'), ['promql:up{job="a`b"}']);
});

test("does not scan code spans inside fenced blocks", () => {
	assert.deepEqual(specs("```text\n`promql:up`\n```"), []);
	assert.deepEqual(specs("```metric\n`promql:up`\n```"), []);
});

test("does not emit unclosed fences or inline spans inside them", () => {
	assert.deepEqual(specs("```metric\npromql:up"), []);
	assert.deepEqual(specs("```text\n`promql:up`"), []);
});

test("supports multiline code spans", () => {
	assert.deepEqual(specs("`promql:sum(\n  rate(x[5m])\n)`"), ["promql:sum(\n  rate(x[5m])\n)"]);
});

test("stops code spans at blank lines", () => {
	assert.deepEqual(specs("`promql:up\n\nmore`"), []);
});

test("normalizes surrounding spaces like CommonMark", () => {
	assert.equal(normalizeCodeSpan(" promql:up "), "promql:up");
	assert.equal(normalizeCodeSpan("  "), "  ");
	assert.deepEqual(specs("` promql:up `"), ["promql:up"]);
});

test("handles CRLF line endings", () => {
	assert.deepEqual(specs("```metric\r\npromql:up\r\n```\r\n"), ["promql:up"]);
});

test("returns blocks in document order", () => {
	const text = "`promql:a`\n```metric\npromql:b\n```\n`promql:c`";
	assert.deepEqual(specs(text), ["promql:a", "promql:b", "promql:c"]);
});
