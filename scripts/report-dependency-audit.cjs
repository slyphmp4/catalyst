const fs = require("node:fs");
const [file, scope, statusText] = process.argv.slice(2);
const status = Number(statusText);
const report = JSON.parse(fs.readFileSync(file, "utf8"));
const severities = ["info", "low", "moderate", "high", "critical", "total"];
const counts = report.metadata?.vulnerabilities;
if ((status !== 0 && status !== 1) || report.error || !counts ||
    !severities.every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0) ||
    !report.vulnerabilities || typeof report.vulnerabilities !== "object" ||
    counts.total !== severities.slice(0, -1).reduce((sum, key) => sum + counts[key], 0)) {
  throw new Error("npm audit did not return a valid advisory report for " + scope);
}
const lines = [
  "### Dependency audit: " + scope,
  "",
  "| Severity | Count |",
  "| --- | ---: |",
  ...severities.map(key => "| " + key + " | " + counts[key] + " |"),
  "",
  "Critical advisories block this check. Remaining non-critical advisories are reported, not waived or considered fixed.",
  ""
];
for (const [name, finding] of Object.entries(report.vulnerabilities)) {
  if (!["high", "critical"].includes(finding.severity)) continue;
  const advisories = (finding.via || []).map(item => typeof item === "string" ? item : item.title + " (" + item.url + ")").join("; ");
  lines.push("- " + name + " [" + finding.severity + ", " + (finding.isDirect ? "direct" : "transitive") + "]: " + advisories);
}
console.log(lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n\n");

if (counts.critical !== 0) {
  console.error("Critical dependency advisories in " + scope + ": " + counts.critical);
  process.exitCode = 1;
}
