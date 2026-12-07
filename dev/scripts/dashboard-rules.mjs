// Prints the dashboard's expressions as recording rules so that promtool checks them (task chart:rules).
// The namespace and interval that Grafana fills in are fixed here. Usage: node dashboard-rules.mjs <dashboard>
import { readFileSync } from "node:fs";

const dashboard = JSON.parse(readFileSync(process.argv[2], "utf8"));
const rules = dashboard.panels.flatMap((panel) =>
  (panel.targets ?? []).map((target, index) => ({
    record: `dashboard:panel${panel.id}_${index}`,
    expr: target.expr.replaceAll("$namespace", "nacho").replaceAll("$__rate_interval", "5m"),
  })),
);
process.stdout.write(`${JSON.stringify({ groups: [{ name: "dashboard", rules }] })}\n`);
