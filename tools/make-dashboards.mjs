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
// Instant Prometheus table, one row per label set, the queries merged side by side.
// opts.cols: column name per query (refId order); numbers then get opts.maps / opts.units by that name.
// A single query's value column is "Value", several are "Value #A", "Value #B", ...
const table = (title, w, qs, opts = {}) => {
  const cols = opts.cols || [];
  const rename = {};
  cols.forEach((c, i) => { rename[qs.length === 1 ? "Value" : `Value #${String.fromCharCode(65 + i)}`] = c; });
  return {
    type: "table", title, w, datasource: PROM,
    targets: targets(...qs).map((t) => ({ ...t, instant: true, format: "table" })),
    transformations: [{ id: "merge" }, { id: "organize", options: { excludeByName: { Time: true, ...opts.hide }, renameByName: rename } }],
    fieldConfig: { defaults: {}, overrides: columnOverrides(opts) },
    options: { showHeader: true, sortBy: opts.sort ? [opts.sort] : [] },
  };
};
// Instant LogQL metric query as a table (labels become columns, the number is "Count").
const logTable = (title, w, expr) => ({
  type: "table", title, w, datasource: LOKI,
  targets: [{ datasource: LOKI, refId: "A", expr, queryType: "instant" }],
  transformations: [{ id: "labelsToFields" }, { id: "merge" }, { id: "organize", options: { excludeByName: { Time: true } } }],
  fieldConfig: { defaults: {}, overrides: [{ matcher: { id: "byType", options: "number" }, properties: [{ id: "displayName", value: "Count" }] }] },
  options: { showHeader: true, sortBy: [{ displayName: "Count", desc: true }] },
});
const logs = (title, w, expr) => ({
  type: "logs", title, w, datasource: LOKI,
  targets: [{ datasource: LOKI, refId: "A", expr }],
  options: { showTime: true, wrapLogMessage: true, sortOrder: "Descending", enableLogDetails: true },
});
const lokiTs = (title, w, unit, expr, legend) => ({
  ...ts(title, w, unit), datasource: LOKI,
  targets: [{ datasource: LOKI, refId: "A", expr, legendFormat: legend }],
});
// mapping: [[value, text, color], ...] -> Grafana value mappings, shown as a coloured cell.
const mappings = (pairs) => [{ type: "value", options: Object.fromEntries(pairs.map(([v, text, color], index) => [String(v), { text, color, index }])) }];
function columnOverrides({ maps = {}, units = {} }) {
  const out = [];
  for (const [name, pairs] of Object.entries(maps)) {
    out.push({ matcher: { id: "byName", options: name }, properties: [
      { id: "mappings", value: mappings(pairs) },
      { id: "custom.cellOptions", value: { type: "color-background", mode: "basic" } },
    ] });
  }
  for (const [name, unit] of Object.entries(units)) out.push({ matcher: { id: "byName", options: name }, properties: [{ id: "unit", value: unit }] });
  return out;
}
const withMappings = (panel, pairs) => ({ ...panel, fieldConfig: { ...panel.fieldConfig, defaults: { ...panel.fieldConfig.defaults, mappings: mappings(pairs) } } });
const green = (v = null) => ({ color: "green", value: v });
const red = (v) => ({ color: "red", value: v });
const amber = (v) => ({ color: "orange", value: v });

const H = 'host=~"$host"';
const FS = `fstype!~"tmpfs|ramfs|overlay|squashfs", ${H}`;

// systemd and alert states as one number per row (the state is a label, so pick the one that is 1).
const UNIT_STATES = [["inactive", "text"], ["active", "green"], ["activating", "blue"], ["deactivating", "orange"], ["failed", "red"]];
const unitState = `max by (host, name) (\n  ${UNIT_STATES.map(([s], i) =>
  `node_systemd_unit_state{state="${s}", name=~".*$unit.*", ${H}} * ${i + 1}`).join("\n  or ")}\n)`;

row("Hosts");
line(4,
  stat("Reporting", 4, "s", [green(), amber(120), red(300)], q(`time() - timestamp(up{job="node", ${H}})`, "{{host}}")),
  stat("Uptime", 4, "s", [green()], q(`time() - node_boot_time_seconds{${H}}`, "{{host}}")),
  stat("Logged in now", 4, "none", [green(), amber(1)], q(`count by (host) (host_login_session_start_time_seconds{${H}}) or sum by (host) (up{job="node", ${H}}) * 0`, "{{host}}")),
  stat("Failed systemd units", 4, "none", [green(), red(1)], q(`sum by (host) (node_systemd_unit_state{state="failed", ${H}})`, "{{host}}")),
  stat("Updates pending / reboot", 4, "none", [green(), amber(1)],
    q(`host_apt_upgrades_pending{${H}}`, "{{host}} updates"), q(`host_reboot_required{${H}}`, "{{host}} reboot")),
  stat("Firing alerts", 4, "none", [green(), red(1)], q('count(ALERTS{alertstate="firing", alertname!="Watchdog"}) or vector(0)', "alerts")),
);
line(6,
  table("Logged in now", 10, [q(`max by (host, user, remote_host, tty, service) (time() - host_login_session_start_time_seconds{${H}})`)],
    { cols: ["For"], units: { For: "s" }, sort: { displayName: "For" } }),
  logs("SSH logins and sudo", 14, `{${H}} |~ "Accepted (publickey|password|keyboard-interactive)|sudo.*COMMAND="`),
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
  ts("Agent: samples waiting / failing to send", 12, "none",
    q(`sum by (host) (prometheus_remote_storage_samples_pending{${H}})`, "{{host}} pending"),
    q(`sum by (host) (rate(prometheus_remote_storage_samples_failed_total{${H}}[$__rate_interval]))`, "{{host}} failed/s")),
);

row("Security (fail2ban)");
line(4,
  withMappings(stat("fail2ban", 6, "none", [red(), green(1)], q(`fail2ban_up{${H}}`, "{{host}}")), [[0, "down", "red"], [1, "running", "green"]]),
  stat("Banned now", 6, "none", [green(), amber(1)], q(`fail2ban_banned_current{${H}}`, "{{host}} {{jail}}")),
  stat("Failing now (within findtime)", 6, "none", [green(), amber(1)], q(`fail2ban_failed_current{${H}}`, "{{host}} {{jail}}")),
  stat("Bans since fail2ban start", 6, "none", [green()], q(`fail2ban_banned_total{${H}}`, "{{host}} {{jail}}")),
);
line(8,
  table("Banned IPs", 7, [q(`max by (host, jail, ip) (fail2ban_banned_ip{${H}})`)], { hide: { Value: true } }),
  logTable("Top offending IPs (time range)", 7,
    `topk(20, sum by (host, jail, ip) (count_over_time({unit="fail2ban.service", ${H}} |~ "Found" | regexp \`\\[(?P<jail>[^\\]]+)\\]\\s+Found (?P<ip>\\S+)\` [$__range])))`),
  logs("Ban / unban events", 10, `{unit="fail2ban.service", ${H}} |~ "\\\\] (Restore )?(Ban|Unban) "`),
);
line(6,
  ts("Failed attempts", 12, "none", q(`sum by (host, jail) (increase(fail2ban_failed_total{${H}}[$__rate_interval]))`, "{{host}} {{jail}}")),
  ts("Bans", 12, "none", q(`sum by (host, jail) (increase(fail2ban_banned_total{${H}}[$__rate_interval]))`, "{{host}} {{jail}}")),
);

row("Systemd units (system manager; rootless containers are under Containers)");
line(10,
  table("Units (filter: $unit)", 24, [
    q(unitState),
    q(`max by (host, name) (time() - node_systemd_unit_start_time_seconds{name=~".*$unit.*", ${H}} > 0)`),
    q(`max by (host, name) (node_systemd_service_restart_total{name=~".*$unit.*", ${H}})`),
  ], {
    cols: ["State", "Active for", "Restarts"],
    maps: { State: UNIT_STATES.map(([s, c], i) => [i + 1, s, c]) },
    units: { "Active for": "s" },
    sort: { displayName: "State", desc: true },
  }),
);

row("Containers");
line(8,
  table("Containers", 24, [
    q(`max by (host, stack, name, image) (podman_container_state{${H}})`),
    q(`max by (host, stack, name, image) (podman_container_health{${H}})`),
    q(`max by (host, stack, name, image) (time() - podman_container_started_seconds{${H}})`),
  ], {
    cols: ["State", "Health", "Up for"],
    maps: {
      State: [[-1, "unknown", "text"], [0, "created", "blue"], [1, "initialized", "blue"], [2, "running", "green"], [3, "stopped", "orange"],
        [4, "paused", "orange"], [5, "exited", "red"], [6, "removing", "orange"], [7, "stopping", "orange"]],
      Health: [[-1, "no check", "text"], [0, "healthy", "green"], [1, "unhealthy", "red"], [2, "starting", "blue"]],
    },
    units: { "Up for": "s" },
  }),
);
line(8,
  ts("Container CPU", 12, "percentunit", q(`sum by (host, name) (rate(podman_container_cpu_seconds_total{${H}}[$__rate_interval]))`, "{{host}}/{{name}}")),
  ts("Container memory", 12, "bytes", q(`sum by (host, name) (podman_container_mem_usage_bytes{${H}})`, "{{host}}/{{name}}")),
);

row("Probes");
line(8,
  table("Probe status", 12, [q("max by (host, probe, instance, module) (probe_success)")],
    { cols: ["Status"], maps: { Status: [[0, "failing", "red"], [1, "ok", "green"]] } }),
  stat("Days until certificate expiry", 6, "d", [red(), amber(10), green(20)], q('(probe_ssl_earliest_cert_expiry - time()) / 86400', "{{instance}}")),
  stat("Days until domain expiry", 6, "d", [red(), amber(30), green(60)], q("domain_expiry_days", "{{domain}}")),
);
line(7,
  ts("Probe duration", 24, "s", q("probe_duration_seconds", "{{host}} → {{instance}} {{module}}")),
);

row("Web (Caddy access log)");
const CADDY = `{container="caddy", ${H}} | json status="status", ip="request.remote_ip", path="request.uri" | __error__=""`;
line(8,
  lokiTs("Requests by status", 12, "none", `sum by (status) (count_over_time(${CADDY} | status!="" [$__interval]))`, "{{status}}"),
  logTable("Top clients (time range)", 6, `topk(15, sum by (ip) (count_over_time(${CADDY} | ip!="" [$__range])))`),
  logTable("Errors 4xx/5xx by path (time range)", 6, `topk(15, sum by (status, path) (count_over_time(${CADDY} | status=~"[45].." [$__range])))`),
);

row("ntfy");
line(7,
  ts("Messages published", 8, "none", q(`sum by (host) (increase(ntfy_messages_published_success{${H}}[$__rate_interval]))`, "{{host}}")),
  ts("Subscribers", 8, "none", q(`sum by (host) (ntfy_subscribers_total{${H}})`, "{{host}}")),
  ts("HTTP requests by code", 8, "reqps", q(`sum by (host, http_code) (rate(ntfy_http_requests_total{${H}}[$__rate_interval]))`, "{{host}} {{http_code}}")),
);

row("Monitoring stack");
line(7,
  ts("Prometheus storage (limit 3 GB)", 8, "bytes",
    q("prometheus_tsdb_storage_blocks_bytes", "blocks"), q("prometheus_tsdb_wal_storage_size_bytes", "WAL")),
  ts("Loki: bytes received", 8, "Bps", q("sum (rate(loki_distributor_bytes_received_total[$__rate_interval]))", "received")),
  lokiTs("Log lines by level", 8, "none", `sum by (level) (count_over_time({${H}} [$__interval]))`, "{{level}}"),
);

row("Alerts");
line(8,
  table("Active alerts", 12, [
    q(`max by (alertname, severity, host, instance) (ALERTS{alertstate="pending", alertname!="Watchdog"} or ALERTS{alertstate="firing", alertname!="Watchdog"} * 2)`),
    q(`max by (alertname, severity, host, instance) (time() - ALERTS_FOR_STATE{alertname!="Watchdog"})`),
  ], {
    cols: ["State", "Active for"],
    maps: { State: [[1, "pending", "orange"], [2, "firing", "red"]] },
    units: { "Active for": "s" },
    sort: { displayName: "State", desc: true },
  }),
  withMappings({
    type: "state-timeline", title: "Alert history (firing)", w: 12, datasource: PROM,
    targets: targets(q('max by (alertname, host) (ALERTS{alertstate="firing", alertname!="Watchdog"})', "{{alertname}} {{host}}")),
    fieldConfig: { defaults: { color: { mode: "fixed", fixedColor: "red" }, custom: { fillOpacity: 80 } }, overrides: [] },
    options: { showValue: "never", mergeValues: true, legend: { showLegend: false } },
  }, [[1, "firing", "red"]]),
);
line(6, {
  ...ts("Alertmanager → ntfy notifications", 24, "none",
    q('sum by (integration) (increase(alertmanager_notifications_total[$__rate_interval]))', "sent {{integration}}"),
    q('sum by (integration) (increase(alertmanager_notifications_failed_total[$__rate_interval]))', "failed {{integration}}")),
  fieldConfig: {
    defaults: { unit: "none", custom: { lineWidth: 1, fillOpacity: 10, showPoints: "never" } },
    overrides: [{ matcher: { id: "byRegexp", options: "failed.*" }, properties: [{ id: "color", value: { mode: "fixed", fixedColor: "red" } }] }],
  },
});

row("Logs");
line(12, logs("Logs ($host, filter: $search)", 24, '{host=~"$host"} |~ "(?i)$search"'));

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
      { name: "unit", label: "Unit filter (regex)", type: "textbox", query: "", current: { text: "", value: "" } },
      { name: "search", label: "Log filter (regex)", type: "textbox", query: "", current: { text: "", value: "" } },
    ],
  },
  panels,
};

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "infra-overview.json"), JSON.stringify(dashboard, null, 2) + "\n");
console.log(`wrote ${panels.length} panels to dashboards/infra-overview.json`);
