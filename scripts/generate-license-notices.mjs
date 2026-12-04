import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");
// 这些 npm 包未附许可证文件；只对已核对的版本使用上游原文副本。
const supplemental = {
  "rehype-katex@7.0.1": "remark-math",
  "remark-math@6.0.0": "remark-math",
  "react-remove-scroll-bar@2.3.8": "react-remove-scroll-bar",
  "react-compiler-runtime@1.0.0": "react-compiler-runtime",
  "@udecode/react-hotkeys@52.0.11": "plate-hotkeys",
  "jotai-x@2.3.4": "jotai-x",
  "slate@0.146.0": "slate",
  "slate-dom@0.146.0": "slate",
  "slate-hyperscript@0.138.3": "slate",
  "slate-react@0.145.1": "slate",
  "zustand-x@6.2.1": "zustand-x",
};
// npm run 提供 CLI 路径；通过 Node 调用，避免 Windows 无法直接执行 npm.cmd。
const npmCli = process.env.npm_execpath;
if (!npmCli)
  throw new Error(
    "Run this script with npm run licenses:generate or npm run licenses:check.",
  );
// 根 override 为修复 KaTeX 安全公告而把 katex 提到 0.19.1，超出 rehype-katex 等上游
// 声明的 ^0.16.0；npm ls 会将其标为 "invalid" 并以非零码退出，但包路径与许可证文件
// 仍然完整。此处沿用其 stdout，只在拿不到任何包路径时才视为失败。
const listed = spawnSync(
  process.execPath,
  [npmCli, "ls", "--omit=dev", "--all", "--parseable"],
  { cwd: root, encoding: "utf8" },
);
if (listed.error) throw listed.error;
const stdout = (listed.stdout ?? "").trim();
if (listed.status !== 0 && !stdout) {
  throw new Error(
    `npm ls failed with status ${listed.status}: ${(listed.stderr ?? "").trim()}`,
  );
}
const paths = stdout.split(/\r?\n/);
const notices = new Map();
// 字体单独使用 OFL；从原字体的 name 表读取版权与保留名称，不套用代码的 MIT。
function fontLicense(path) {
  const bytes = readFileSync(path);
  for (let i = 0; i < bytes.readUInt16BE(4); i++) {
    const record = 12 + i * 16;
    if (bytes.toString("ascii", record, record + 4) !== "name") continue;
    const offset = bytes.readUInt32BE(record + 8);
    const start = offset + bytes.readUInt16BE(offset + 4);
    for (let j = 0; j < bytes.readUInt16BE(offset + 2); j++) {
      const name = offset + 6 + j * 12;
      if (bytes.readUInt16BE(name + 6) !== 13) continue;
      const platform = bytes.readUInt16BE(name);
      const length = bytes.readUInt16BE(name + 8);
      const position = start + bytes.readUInt16BE(name + 10);
      const text = new TextDecoder(
        platform === 0 || platform === 3 ? "utf-16be" : "latin1",
      ).decode(bytes.subarray(position, position + length));
      if (!text.includes("SIL Open Font License, Version 1.1"))
        throw new Error(`Unrecognized font license: ${path}`);
      return text;
    }
  }
  throw new Error(`Missing font license: ${path}`);
}
for (const path of paths) {
  const pkg = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
  if (pkg.name === "solvemate" || pkg.name.startsWith("@solvemate/")) continue;
  // 网页与 Electron 渲染进程只使用 WebAssembly，Node 的原生运行时不进入产物。
  if (/^@embedpdf\/engine-runtime-(?!wasm32$)/.test(pkg.name)) continue;
  const key = `${pkg.name}@${pkg.version}`;
  const files = readdirSync(path)
    .filter((file) => /^(licen[cs]e|copying|notice)(\.|$|-)/i.test(file))
    .sort();
  let body = files
    .map((file) => `${file}\n${readFileSync(join(path, file), "utf8").trim()}`)
    .join("\n\n");
  if (!body && supplemental[key]) {
    body = readFileSync(
      join(root, "scripts/licenses", `${supplemental[key]}.txt`),
      "utf8",
    ).trim();
  }
  if (!body) throw new Error(`Missing license text for ${key}`);
  if (pkg.name === "@embedpdf/engine-runtime-wasm32") {
    body +=
      "\n\nEmbedPDF Runtime upstream license (includes PDFium):\n" +
      readFileSync(
        join(root, "scripts/licenses/embedpdf-runtime-upstream.txt"),
        "utf8",
      ).trim();
  }
  if (pkg.name === "@embedpdf/default-fallback-fonts") {
    body +=
      "\n\nNoto font license:\n" +
      readFileSync(join(path, "licenses/Noto-Apache-2.0.txt"), "utf8").trim();
  }
  if (pkg.name === "katex") {
    const fonts = join(path, "dist/fonts");
    const records = readdirSync(fonts)
      .filter((file) => file.endsWith(".ttf"))
      .sort()
      .map((file) => `${file}\n${fontLicense(join(fonts, file))}`)
      .join("\n\n");
    if (!records) throw new Error("Missing KaTeX fonts");
    body +=
      "\n\nFont copyright and reserved names (also apply to corresponding WOFF/WOFF2 files):\n\n" +
      records +
      "\n\n" +
      readFileSync(join(root, "scripts/licenses/OFL-1.1.txt"), "utf8").trim();
  }
  // 统一换行符并移除行尾空白，保留许可证正文与版权信息。
  notices.set(
    key,
    `${key}\nDeclared license: ${pkg.license}\n\n${body.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "")}`,
  );
}
notices.set(
  "SolveMate Print (derived from Noto Sans SC)",
  "SolveMate Print (derived from Noto Sans SC)\nDeclared license: OFL-1.1\n\n" +
    readFileSync(join(root, "apps/web/src/assets/fonts/OFL.txt"), "utf8")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+$/gm, "")
      .trim(),
);
const text =
  "SolveMate third-party licenses\n\nGenerated from installed production dependencies.\nDependencies retain their respective copyrights and licenses.\n\n" +
  [...notices.entries()]
    .sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([, value]) => value)
    .join("\n\n" + "=".repeat(72) + "\n\n") +
  "\n";
const outputs = new Map([
  ["apps/web/public/third-party-licenses.txt", text],
  ["apps/web/public/LICENSE.txt", readFileSync(join(root, "LICENSE"), "utf8")],
  ["apps/server/LICENSE", readFileSync(join(root, "LICENSE"), "utf8")],
]);
for (const [file, content] of outputs) {
  const path = join(root, file);
  if (check) {
    if (readFileSync(path, "utf8") !== content)
      throw new Error(
        `Outdated ${relative(root, path)}; run npm run licenses:generate`,
      );
  } else writeFileSync(path, content);
}
console.log(
  `License notices ${check ? "verified" : "generated"} for ${notices.size} dependencies.`,
);
