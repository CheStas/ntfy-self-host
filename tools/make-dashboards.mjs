// Generates stacks/monitoring/grafana/dashboards/*.json. Edit here, run `node tools/make-dashboards.mjs`,
// commit both.
// Grafana loads the JSON read-only (provisioning), so this file is the source of truth.
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const out = join(dirname(fileURLToPath(import.meta.url)), "../stacks/monitoring/grafana/dashboards");
const PROM = { type: "prometheus", uid: "prometheus" };
const LOKI = { type: "loki", uid: "loki" };

let id = 0;
let y = 0;
const panels = [];
const row = (title) => { panels.push({ type: "row", title, id: ++id, gridPos: { x: 0, y: y++, w: 24, h: 1 }, collapsed: false }); };
// Lays panels out left to right in a row of the given height.
function line(h, ...items) {
  let x = 0;
  for (const p of items) {
    panels.push({ ...p, id: ++id, gridPos: { x, y, w: p.w, h } });
    delete panels.at(-1).w;
    x += p.w;
  }
  y += h;
}
const q = (expr, legend = "") => ({ datasource: PROM, expr, legendFormat: legend });
const targets = (...qs) => qs.map((t, i) => ({ ...t, refId: String.fromCharCode(65 + i) }));
const ts = (title, w, unit, ...qs) => ({
  type: "timeseries", title, w, datasource: PROM, targets: targets(...qs),
  fieldConfig: { defaults: { unit, custom: { lineWidth: 1, fillOpacity: 10, showPoints: "never" } }, overrides: [] },
  options: { legend: { displayMode: "list", placement: "bottom" }, tooltip: { mode: "multi" } },
});
const stat = (title, w, unit, thresholds, ...qs) => ({
  type: "stat", title, w, datasource: PROM, targets: targets(...qs),
  fieldConfig: { defaults: { unit, thresholds: { mode: "absolute", steps: thresholds }, color: { mode: "thresholds" } }, overrides: [] },
  options: { reduceOptions: { calcs: ["lastNotNull"] }, colorMode: "background", graphMode: "none", textMode: "value_and_name" },
});
const table = (title, w, ...qs) => ({
  type: "table", title, w, datasource: PROM,
  targets: targets(...qs).map((t) => ({ ...t, instant: true, format: "table" })),
  transformations: [{ id: "merge" }, { id: "organize", options: { excludeByName: { Time: true } } }],
  options: { showHeader: true },
});
const green = (v = null) => ({ color: "green", value: v });
const red = (v) => ({ color: "red", value: v });
const amber = (v) => ({ color: "orange", value: v });

const H = 'host=~"$host"';
const FS = `fstype!~"tmpfs|ramfs|overlay|squashfs", ${H}`;

row("Hosts");
line(4,
  stat("Reporting", 6, "s", [green(), amber(120), red(300)], q(`time() - timestamp(up{job="node", ${H}})`, "{{host}}")),
  stat("Uptime", 6, "s", [green()], q(`time() - node_boot_time_seconds{${H}}`, "{{host}}")),
  stat("Failed systemd units", 6, "none", [green(), red(1)], q(`sum by (host) (node_systemd_unit_state{state="failed", ${H}})`, "{{host}}")),
  stat("Firing alerts", 6, "none", [green(), red(1)], q('count(ALERTS{alertstate="firing", alertname!="Watchdog"}) or vector(0)', "alerts")),
);
line(8,
  ts("CPU busy", 8, "percentunit", q(`1 - avg by (host) (rate(node_cpu_seconds_total{mode="idle", ${H}}[$__rate_interval]))`, "{{host}}")),
  ts("Memory used", 8, "percentunit", q(`1 - node_memory_MemAvailable_bytes{${H}} / node_memory_MemTotal_bytes{${H}}`, "{{host}}")),
  ts("Load (15m) per CPU", 8, "none", q(`node_load15{${H}} / on(host) group_left count by (host) (node_cpu_seconds_total{mode="idle", ${H}})`, "{{host}}")),
);
line(8,
  ts("Disk used", 8, "percentunit", q(`1 - node_filesystem_avail_bytes{${FS}} / node_filesystem_size_bytes{${FS}}`, "{{host}} {{mountpoint}}")),
  ts("Disk I/O", 8, "Bps",
    q(`sum by (host) (rate(node_disk_read_bytes_total{${H}}[$__rate_interval]))`, "{{host}} read"),
    q(`sum by (host) (rate(node_disk_written_bytes_total{${H}}[$__rate_interval]))`, "{{host}} write")),
  ts("Network", 8, "bps",
    q(`sum by (host) (rate(node_network_receive_bytes_total{device!~"lo|veth.*|tap.*|podman.*", ${H}}[$__rate_interval])) * 8`, "{{host}} in"),
    q(`sum by (host) (rate(node_network_transmit_bytes_total{device!~"lo|veth.*|tap.*|podman.*", ${H}}[$__rate_interval])) * 8`, "{{host}} out")),
);
line(6,
  ts("Temperature", 12, "celsius", q(`node_thermal_zone_temp{${H}}`, "{{host}} {{type}}"), q(`node_hwmon_temp_celsius{${H}}`, "{{host}} {{chip}} {{sensor}}")),
  ts("Agent: samples waiting to be sent", 12, "none", q(`sum by (host) (prometheus_remote_storage_samples_pending{${H}})`, "{{host}}")),
);

row("Containers");
line(8,
  table("Containers", 24,
    q(`max by (host, stack, name, image) (podman_container_state{${H}})`, ""),
    q(`max by (host, stack, name, image) (podman_container_health{${H}})`, ""),
    q(`max by (host, stack, name, image) (time() - podman_container_started_seconds{${H}})`, "")),
);
line(8,
  ts("Container CPU", 12, "percentunit", q(`sum by (host, name) (rate(podman_container_cpu_seconds_total{${H}}[$__rate_interval]))`, "{{host}}/{{name}}")),
  ts("Container memory", 12, "bytes", q(`sum by (host, name) (podman_container_mem_usage_bytes{${H}})`, "{{host}}/{{name}}")),
);

row("Probes");
line(8,
  table("Probe status (1 = ok)", 12, q("probe_success", "")),
  stat("Days until certificate expiry", 6, "d", [red(), amber(10), green(20)], q('(probe_ssl_earliest_cert_expiry - time()) / 86400', "{{instance}}")),
  stat("Days until domain expiry", 6, "d", [red(), amber(30), green(60)], q("domain_expiry_days", "{{domain}}")),
);
line(7,
  ts("Probe duration", 24, "s", q("probe_duration_seconds", "{{host}} → {{instance}} {{module}}")),
);

row("ntfy");
line(7,
  ts("Messages published", 8, "none", q(`sum by (host) (increase(ntfy_messages_published_success{${H}}[$__rate_interval]))`, "{{host}}")),
  ts("Subscribers", 8, "none", q(`sum by (host) (ntfy_subscribers_total{${H}})`, "{{host}}")),
  ts("HTTP requests by code", 8, "reqps", q(`sum by (host, http_code) (rate(ntfy_http_requests_total{${H}}[$__rate_interval]))`, "{{host}} {{http_code}}")),
);

row("Logs");
line(12, {
  type: "logs", title: "Logs ($host, filter: $search)", w: 24, datasource: LOKI,
  targets: [{ datasource: LOKI, refId: "A", expr: '{host=~"$host"} |~ "(?i)$search"' }],
  options: { showTime: true, wrapLogMessage: true, sortOrder: "Descending", enableLogDetails: true },
});

const dashboard = {
  uid: "infra-overview",
  title: "Infra overview",
  tags: ["infra"],
  timezone: "browser",
  refresh: "1m",
  time: { from: "now-24h", to: "now" },
  schemaVersion: 39,
  templating: {
    list: [
      { name: "host", label: "Host", type: "query", datasource: PROM, query: { query: 'label_values(up{job="node"}, host)', refId: "host" },
        refresh: 2, includeAll: true, multi: true, current: { text: "All", value: "$__all" } },
      { name: "search", label: "Log filter (regex)", type: "textbox", query: "", current: { text: "", value: "" } },
    ],
  },
  panels,
};

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "infra-overview.json"), JSON.stringify(dashboard, null, 2) + "\n");
console.log(`wrote ${panels.length} panels to dashboards/infra-overview.json`);
