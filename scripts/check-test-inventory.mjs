import { readFile, readdir, access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (name) => readFile(resolve(root, name), "utf8");
const [guide, cases, failures] = await Promise.all([
  read("docs/testing.md"),
  read("docs/testing/test-cases.md"),
  read("docs/testing/failures.md"),
]);
const errors = [];
const ids = [...cases.matchAll(/^\|\s*([A-Z]+-\d+)\s*\|/gm)].map((m) => m[1]);
if (new Set(ids).size !== ids.length) errors.push("Duplicate test case IDs");
if (ids.includes("READ-09")) errors.push("READ-09 is retired");
const specs = (await readdir(resolve(root, "e2e"))).filter((name) =>
  name.endsWith(".spec.ts"),
);
const linked = [...guide.matchAll(/\]\(\.\.\/e2e\/([^/)]+\.spec\.ts)\)/g)].map(
  (m) => m[1],
);
for (const name of specs) {
  if (!linked.includes(name)) errors.push(`Missing test index entry: ${name}`);
}
for (const name of new Set([
  ...linked,
  ...[...cases.matchAll(/e2e:([\w.-]+\.spec\.ts)/g)].map((m) => m[1]),
])) {
  if (!specs.includes(name)) errors.push(`Missing test script: ${name}`);
}
// 缺陷编号是历史锚点，退役或暂缓也必须保留状态。
for (let n = 1; n <= 14; n++) {
  const id = `F-${String(n).padStart(2, "0")}`;
  if (!failures.includes(`| ${id} |`))
    errors.push(`Missing defect status: ${id}`);
}
const fixtureGuide = await read("e2e/fixtures/README.md");
for (const name of new Set(
  [...fixtureGuide.matchAll(/`([^`/]+\.(?:json|pdf|pptx|txt|zip))`/g)].map(
    (m) => m[1],
  ),
)) {
  try {
    await access(resolve(root, "e2e/fixtures", name));
  } catch {
    errors.push(`Missing fixture: ${name}`);
  }
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `Test inventory valid: ${ids.length} cases, ${specs.length} browser scripts, 14 defect statuses.`,
  );
}
