import { RangeSetBuilder, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";
import { editorInfoField, editorLivePreviewField, type TFile } from "obsidian";
import { collectInlineMetricBlocks, type InlineMetricBlock } from "../lib/inline-metric";

export interface InlineMetricRenderer {
	renderInlineMetric(wrapper: HTMLElement, file: TFile, spec: string): void;
}

function isLivePreview(state: EditorState): boolean {
	try {
		return state.field(editorLivePreviewField, false) === true;
	} catch {
		return false;
	}
}

function selectionTouches(state: EditorState, from: number, to: number): boolean {
	return state.selection.ranges.some((range) => range.from <= to && range.to >= from);
}

class InlineMetricWidget extends WidgetType {
	constructor(
		private readonly block: InlineMetricBlock,
		private readonly renderer: InlineMetricRenderer,
	) {
		super();
	}

	eq(other: InlineMetricWidget): boolean {
		return other.block.kind === this.block.kind && other.block.spec === this.block.spec;
	}

	get estimatedHeight(): number {
		return this.block.kind === "fenced" ? 30 : -1;
	}

	// Let the editor handle mouse events so clicking a chip can move the cursor
	// into the source, while keyboard events stay with the widget's link.
	ignoreEvent(event: Event): boolean {
		return !(event instanceof MouseEvent);
	}

	toDOM(view: EditorView): HTMLElement {
		const wrapper = createEl(this.block.kind === "fenced" ? "div" : "span");
		wrapper.className = this.block.kind === "fenced"
			? "fd-inline-metric fd-metric-block"
			: "fd-inline-metric";
		wrapper.dataset.metricRaw = this.block.spec;
		const file = view.state.field(editorInfoField, false)?.file;
		if (file) {
			// The widget is not attached to the document until toDOM returns, and
			// the metric renderer drops updates for detached hosts.
			window.setTimeout(() => {
				if (!wrapper.isConnected) return;
				this.renderer.renderInlineMetric(wrapper, file, this.block.spec);
			}, 0);
		}
		return wrapper;
	}
}

function buildDecorations(state: EditorState, renderer: InlineMetricRenderer): DecorationSet {
	if (!isLivePreview(state)) return Decoration.none;
	const blocks = collectInlineMetricBlocks(state.doc.toString());
	if (blocks.length === 0) return Decoration.none;
	const builder = new RangeSetBuilder<Decoration>();
	for (const block of blocks) {
		if (selectionTouches(state, block.from, block.to)) continue;
		builder.add(
			block.from,
			block.to,
			Decoration.replace({
				widget: new InlineMetricWidget(block, renderer),
				block: block.kind === "fenced",
			}),
		);
	}
	return builder.finish();
}

export function createInlineMetricExtension(renderer: InlineMetricRenderer): Extension {
	const field = StateField.define<DecorationSet>({
		create(state) {
			return buildDecorations(state, renderer);
		},
		update(decorations, transaction) {
			// An empty set is rebuilt once more after the editor is created, in
			// case the live preview field was not available during create().
			if (
				decorations.size === 0 ||
				transaction.docChanged ||
				transaction.selection ||
				isLivePreview(transaction.startState) !== isLivePreview(transaction.state)
			) {
				return buildDecorations(transaction.state, renderer);
			}
			return decorations.map(transaction.changes);
		},
		provide: (field) => EditorView.decorations.from(field),
	});

	// Force the state field to run once after construction when the editor was
	// opened in live preview and the document may contain a metric.
	const initializer = ViewPlugin.fromClass(class {
		constructor(view: EditorView) {
			window.setTimeout(() => {
				if (!view.dom.isConnected || !isLivePreview(view.state)) return;
				if (view.state.field(field).size > 0) return;
				if (!view.state.doc.toString().includes("promql:")) return;
				view.dispatch({});
			}, 0);
		}
	});

	return [field, initializer];
}
