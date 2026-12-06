// Gibt die Ausdrücke des Dashboards als Aufzeichnungsregeln aus, damit promtool sie prüft (task chart:rules).
// Namespace und Intervall, die Grafana einsetzt, stehen dabei fest. Aufruf: node dashboard-rules.mjs <Dashboard>
import { readFileSync } from "node:fs";

const dashboard = JSON.parse(readFileSync(process.argv[2], "utf8"));
const rules = dashboard.panels.flatMap((panel) =>
  (panel.targets ?? []).map((target, index) => ({
    record: `dashboard:panel${panel.id}_${index}`,
    expr: target.expr.replaceAll("$namespace", "nacho").replaceAll("$__rate_interval", "5m"),
  })),
);
process.stdout.write(`${JSON.stringify({ groups: [{ name: "dashboard", rules }] })}\n`);
