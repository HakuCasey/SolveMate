import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
const root = resolve(import.meta.dirname, "..");
const doc = await readFile(resolve(root, "docs/testing/test-cases.md"), "utf8");
const old = new Map();
const path = resolve(root, "docs/testing/desktop-results.csv");
// 执行表以 JSON 为正式状态来源，CSV 仅为可读导出，避免修改清单时丢失验收证据。
const ledgerPath = resolve(root, "docs/testing/desktop-results.json");
try {
  for (const row of JSON.parse(await readFile(ledgerPath, "utf8")))
    old.set(row.id, { status: row.status, evidence: row.evidence });
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const cases = [...doc.matchAll(/^\|\s*([A-Z]+-\d+)\s*\|([^\n]+)$/gm)].map(
  (match) => {
    const [kind, action, expected, coverage] = match[2]
      .split("|")
      .map((value) => value.trim());
    return {
      id: match[1],
      group: "功能",
      action,
      expected,
      coverage,
      status: "未执行",
      evidence: "",
      ...old.get(match[1]),
    };
  },
);
// Playwright 的清单展开参数化用例，避免手写第二套组合及漏收新增文件。
const listed = JSON.parse(
  execFileSync(
    process.execPath,
    [
      resolve(root, "node_modules/playwright/cli.js"),
      "test",
      "-c",
      "playwright.desktop.config.ts",
      "--list",
      "--reporter=json",
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
  ),
);
function collect(suites) {
  for (const suite of suites) {
    for (const spec of suite.specs ?? []) {
      const match = /^(DN-[A-Z]+-\d+) (.+)$/.exec(spec.title);
      if (!match) continue;
      const [, id, action] = match;
      cases.push({
        id,
        group: "桌面组合",
        action,
        expected: "见对应脚本断言与特性规格；使用真实安装包窗口执行",
        coverage: `e2e/${spec.file}`,
        status: "未执行",
        evidence: "",
        ...old.get(id),
      });
    }
    collect(suite.suites ?? []);
  }
}
collect(listed.suites);
if (new Set(cases.map((value) => value.id)).size !== cases.length)
  throw new Error("Duplicate desktop test ID");
// 可传入已保留的 Playwright JSON 报告。只按稳定编号登记实际执行结果，
// 不把同文件通过推定为全部人工用例通过；条件跳过不会覆盖之前的实测证据。
const byId = new Map(cases.map((row) => [row.id, row]));
for (const reportPath of process.argv.slice(2)) {
  const report = JSON.parse(await readFile(resolve(root, reportPath), "utf8"));
  if (!report.config?.configFile?.endsWith("playwright.desktop.config.ts"))
    throw new Error(`Not a desktop report: ${reportPath}`);
  const visit = (suites) => {
    for (const suite of suites) {
      for (const spec of suite.specs ?? []) {
        const id = /^(DN-[A-Z]+-\d+) /.exec(spec.title)?.[1];
        const row = byId.get(id);
        if (!row) continue;
        const results = (spec.tests ?? []).flatMap(
          (test) => test.results ?? [],
        );
        const executed = results.filter(
          (result) => result.status !== "skipped",
        );
        if (!executed.length) continue;
        row.status = executed.every((result) => result.status === "passed")
          ? "通过"
          : "失败";
        row.evidence = `${reportPath} · ${spec.title}`;
      }
      visit(suite.suites ?? []);
    }
  };
  visit(report.suites ?? []);
}
await writeFile(ledgerPath, JSON.stringify(cases, null, 2) + "\n");
const columns = [
  "id",
  "group",
  "action",
  "expected",
  "coverage",
  "status",
  "evidence",
];
const cell = (value) => '"' + String(value ?? "").replaceAll('"', '""') + '"';
await writeFile(
  path,
  [
    columns.join(","),
    ...cases.map((row) => columns.map((column) => cell(row[column])).join(",")),
  ].join("\n") + "\n",
);
console.log(
  `Desktop inventory: ${cases.length} cases. Existing execution evidence retained.`,
);
