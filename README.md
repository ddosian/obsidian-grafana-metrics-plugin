# Grafana Metrics

Grafana Metrics shows live Prometheus query results directly in Obsidian note properties and Bases table cells. It replaces the displayed property value with a compact live metric chip while leaving the YAML frontmatter untouched.

## Features

- Show live Prometheus results in properties whose value starts with `promql:`, with optional units and `$host` substitution.
- Display metric chips in both the Properties panel and Bases table cells.
- Right-click a Prometheus property to edit its icon, colour, and any number of custom thresholds.
- Use Catppuccin Mocha colour presets or custom colour pickers.
- Connect to Grafana with a URL and a token stored in Obsidian's secret storage.
- Refresh metrics automatically or force a refresh from the command palette and property context menu.
- Draw a sparkline for range queries with the optional `|range=<window>` suffix.
- Keep the last successful value visible when Grafana is temporarily unreachable.

## Usage

Set a property's value to `promql:<expression>[|<unit>]`. The format is `promql:<expression>` with an optional unit after `|`.

```yaml
---
datasource: prometheus-prod-01
cpu: 'promql:100 - avg((rate(node_cpu_seconds_total{mode="idle"}[5m])) and on(instance) node_uname_info{nodename="$host"}) * 100|%'
ram: 'promql:100 * (1 - ((node_memory_MemAvailable_bytes and on(instance) node_uname_info{nodename="$host"}) / (node_memory_MemTotal_bytes and on(instance) node_uname_info{nodename="$host"})))|%'
storage: 'promql:100 * (1 - ((node_filesystem_avail_bytes{mountpoint="/",fstype!="tmpfs"} and on(instance) node_uname_info{nodename="$host"}) / (node_filesystem_size_bytes{mountpoint="/",fstype!="tmpfs"} and on(instance) node_uname_info{nodename="$host"})))|%'
---
```

`$host` is replaced with the note name in lowercase, and the unit is appended to the result, for example `%` or `B/s`. Use `|duration` (or `|uptime`) for a result in seconds to display it as years, months, days, hours, minutes, and seconds, for example `1y 2mo 3d 4h 5m 6s`. Add `|range=<window>` (for example `|range=1h`) to request a range instead of an instant value; the chip shows the latest value and a sparkline of the series. Use YAML single quotes around the whole value because PromQL usually contains double quotes.

On Talos Linux the root mount is read-only and the usable EPHEMERAL partition is mounted at `/var`, so Talos node notes query `mountpoint="/var"` instead of `mountpoint="/"`. All other hosts use `/`.

### Styling and thresholds

Right-click a Prometheus property and choose **Edit icon, colour and limits...** to set a Lucide icon name, a default hex colour, and any number of thresholds. Each threshold has a value and its own colour; the colour of the highest reached threshold is used. Add and remove threshold rows with the buttons in the editor. Older warning/critical settings are converted to thresholds automatically. Each colour field offers named Catppuccin Mocha presets plus a custom colour picker. Choices are saved in plugin settings, not in the note.

By default the icon is chosen from the property name: `cpu` uses a CPU icon, `ram` or `mem` a memory icon, `storage` or `disk` a hard-drive icon, and anything else an activity icon. **Use default style** in the same menu removes all overrides.

### Data sources and credentials

A `datasource` property selects which Prometheus datasource to query, matched by UID first and then by name. If the property is absent and Grafana has exactly one Prometheus datasource, it is used automatically.

Configure the connection under **Settings -> Grafana Metrics**:

- **Grafana URL** - the base URL of your Grafana instance, for example `https://grafana.example.com`. HTTPS is required; plain HTTP is only accepted for `localhost`.
- **Grafana token** - select the Obsidian secret that holds a Grafana service account token. The plugin stores only the secret's ID; the token itself stays in Obsidian's secret storage (backed by the operating system keychain), never in the plugin's `data.json` or in your vault.

Use **Test connection** in the settings to verify the URL, token secret, and Prometheus data source discovery.

The plugin talks to your Grafana server over the network and, being a desktop-only plugin, only works in the desktop app.

Values refresh every 30 seconds by default; change this under **Settings -> Grafana Metrics**. The **Refresh metrics** command and the property right-click menu force an immediate refresh. Live metric fetching is desktop only.

## Development

```sh
npm install
npm run build
```

Use `npm run dev` while developing to rebuild on changes. The distributable plugin consists of `manifest.json`, `main.js`, and `styles.css`.
