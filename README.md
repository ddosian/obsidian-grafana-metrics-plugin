# Grafana Metrics

Grafana Metrics shows live Prometheus query results directly in Obsidian note properties and Bases table cells. It replaces the displayed property value with a compact live metric chip while leaving the YAML frontmatter untouched.

## Features

- Show live Prometheus results in properties whose value starts with `promql:`.
- Render metrics from inline code spans and `metric` code blocks in the note body.
- Display metric chips in both the Properties panel and Bases table cells.
- Right-click a Prometheus property to edit its icon, colour, and any number of custom thresholds.
- Use Catppuccin Mocha colour presets or custom colour pickers.
- Connect to Grafana with a URL and a token stored in Obsidian's secret storage.
- Refresh metrics automatically or force a refresh from the command palette and property context menu.
- Draw a sparkline for range queries with the optional `|range=<window>` suffix.
- Keep the last successful value visible when Grafana is temporarily unreachable.
- Combine several expressions with `;;` and aggregate them with `|agg=sum|max|min|avg`.
- Substitute frontmatter fields and built-in variables such as `$host`, `$datasource`, `$file`, `$path`, and `$today`.
- Format values with units, byte units, percent, fixed precision, or compact notation.
- Open metric chips in Grafana Explore or a configured dashboard.
- Optionally show matching Grafana alert state on metric chips.
- Override datasource and refresh interval per note or folder.
- Import, export, and reset plugin settings without touching Obsidian secrets.
- Install the plugin's built-in agent skills into the vault so AI agents can write metric properties and pull Prometheus values.

## Usage

Set a property's value to `promql:<expression>[;;<expression>...][|options]`. Options are separated by `|` and can appear in any order.

```yaml
---
datasource: prometheus-prod-01
cpu: 'promql:100 - avg((rate(node_cpu_seconds_total{mode="idle"}[5m])) and on(instance) node_uname_info{nodename="$host"}) * 100|%'
ram: 'promql:100 * (1 - ((node_memory_MemAvailable_bytes and on(instance) node_uname_info{nodename="$host"}) / (node_memory_MemTotal_bytes and on(instance) node_uname_info{nodename="$host"})))|%'
storage: 'promql:100 * (1 - ((node_filesystem_avail_bytes{mountpoint="/",fstype!="tmpfs"} and on(instance) node_uname_info{nodename="$host"}) / (node_filesystem_size_bytes{mountpoint="/",fstype!="tmpfs"} and on(instance) node_uname_info{nodename="$host"})))|%'
---
```

`$host` is replaced with the note name in lowercase. `$datasource`, `$file`, `$path`, `$today`, and any frontmatter field are also available; use `$$name` for a literal `$name`. Use `|duration` (or `|uptime`) for a result in seconds to display it as years, months, days, hours, minutes, and seconds, for example `1y 2mo 3d 4h 5m 6s`. `|bytes` formats byte values, and `|percent` appends `%`. Add `|precision=2` for fixed decimals and `|compact=true` for compact numbers.

Add `|range=<window>` (for example `|range=1h`) to request a range instead of an instant value; the chip shows the latest value and a sparkline of the series. Combine expressions with `;;` and choose an aggregation with `|agg=sum`, `|agg=max`, `|agg=min`, or `|agg=avg` (the default). Use YAML single quotes around the whole value because PromQL usually contains double quotes.

Expressions may be Unicode and multiline, and there is no fixed expression length limit. To keep a property pure PromQL, put options in frontmatter instead of the suffix: `promql-options: "range=6h|agg=sum"` applies to the whole note, and `<property>-options` applies to one property. Variables also support `${name}` for names containing dashes or dots; use `$$name` for a literal `$name`.

Queries are checked for balanced brackets, quotes, and comments before they are sent, and validated against Prometheus's own parser through Grafana when that endpoint is available. Grafana remains the final authority for PromQL syntax.

### Inline metrics

The same `promql:` syntax works in the note body, so a metric can sit in a sentence, a Markdown table, or an embedded note:

```markdown
CPU is `promql:100 - avg(rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100|%` right now.
```

Fenced blocks also work with the `metric` or `promql-metric` language:

````markdown
```metric
promql:sum(http_requests_total)|range=1h|agg=sum
```
````

Inline and fenced metrics use the same options, variables, caching, stale-value handling, and Grafana links as properties. Note-level `promql-options` and `metric-options` apply; `<property>-options` does not, since there is no property. Their style key is `inline`, so right-click an inline chip to edit its icon, colour, and thresholds, or set it under the `inline` key when importing settings. Code spans inside fenced blocks are ignored, and escaped backticks (`` \` ``) do not start a metric.

```yaml
requests: 'promql:sum(http_requests_total{job="api"});;sum(http_requests_total{job="worker"})|agg=sum|range=6h'
```

On Talos Linux the root mount is read-only and the usable EPHEMERAL partition is mounted at `/var`, so Talos node notes query `mountpoint="/var"` instead of `mountpoint="/"`. All other hosts use `/`.

### Styling and thresholds

Right-click a Prometheus property and choose **Edit icon, colour and limits...** to set a Lucide icon name, a default hex colour, and any number of thresholds. Each threshold has a value and its own colour; the colour of the highest reached threshold is used. Add and remove threshold rows with the buttons in the editor. Older warning/critical settings are converted to thresholds automatically. Each colour field offers named Catppuccin Mocha presets plus a custom colour picker. Choices are saved in plugin settings, not in the note.

By default the icon is chosen from the property name: `cpu` uses a CPU icon, `ram` or `mem` a memory icon, `storage` or `disk` a hard-drive icon, and anything else an activity icon. **Use default style** in the same menu removes all overrides.

### Data sources and overrides

A `datasource` property selects which Prometheus datasource to query, matched by UID first and then by name. If the property is absent and Grafana has exactly one Prometheus datasource, it is used automatically. A `refresh` or `refreshInterval` property overrides the refresh interval for that note. Folder overrides can be configured as JSON in settings, keyed by folder path.

Configure the connection under **Settings -> Grafana Metrics**:

- **Grafana URL** - the base URL of your Grafana instance, for example `https://grafana.example.com`. HTTPS is required; plain HTTP is only accepted for `localhost`.
- **Grafana token** - select the Obsidian secret that holds a Grafana service account token. The plugin stores only the secret's ID; the token itself stays in Obsidian's secret storage (backed by the operating system keychain), never in the plugin's `data.json` or in your vault.
- **Grafana dashboard URL** - optional target used instead of Explore when a metric chip is clicked.
- **Link metric chips to Grafana** - enable or disable click-through.
- **Show Grafana alert state** - mark chips whose expression matches a firing or pending Grafana alert rule.
- **Install agent skills** - copy the plugin's built-in skills into the vault. Existing copies are refreshed when the plugin's content differs, and they are removed again when the toggle is turned off.
- **Skills folder** - where the skills are installed, `.agents/skills` by default. Changing it moves the skills to the new folder.
- **Share Grafana credentials with agents** - write `GRAFANA_URL` and `GRAFANA_TOKEN` to `.credentials/grafana.env` in the skills folder so agents can source it instead of asking for a token. A `.gitignore` in that folder ignores everything, so the file cannot be committed by accident. The token is written in plain text; leave this off unless you trust the vault.
- **Folder overrides** - JSON such as `{"Projects/Homelab": {"datasource": "prometheus-prod", "refreshInterval": 15}}`.

Use **Test connection** in the settings to verify the URL, token secret, and Prometheus data source discovery. **Export settings**, **Import settings**, and **Reset settings** manage the plugin configuration; Obsidian secrets are never exported or deleted.

The plugin talks to your Grafana server over the network and, being a desktop-only plugin, only works in the desktop app.

Values refresh every 30 seconds by default; change this under **Settings -> Grafana Metrics**. The **Refresh metrics** command and the property right-click menu force an immediate refresh. Live metric fetching is desktop only.

## Development

```sh
npm install
npm test
npm run build
```

Use `npm run dev` while developing to rebuild on changes. The distributable plugin consists of `manifest.json`, `main.js`, and `styles.css`.

## Project structure

```text
src/
  main.ts              Plugin entry point and metric controller
  settings.ts          Settings types, defaults, and normalization
  types.ts             Shared runtime types and constants
  lib/
    dom.ts             DOM and frontmatter helpers
    format.ts          Metric value formatting and aggregation
    grafana.ts         Grafana request helpers
    inline-metric.ts   Markdown code span and fenced block parsing
    metric-query.ts    promql: property parsing and validation
    metric-style.ts    Metric style normalization
    skills.ts          Built-in agent skills and their install plan
    token-secret.ts    Secret storage migration helpers
  ui/
    live-preview.ts    CodeMirror extension for metrics in live preview
    metric-style-modal.ts
    settings-import-modal.ts
    settings-tab.ts
tests/                 Node test runner suites
main.js                Generated bundle (do not edit by hand)
```
