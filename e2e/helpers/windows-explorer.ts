import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "../desktop-fixture";

function explorerState() {
  const output = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-Command",
      `$ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      $session = (Get-Process -Id $PID).SessionId
      $processes = @(Get-Process explorer -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session)
      $shell = New-Object -ComObject Shell.Application
      $windows = $shell.Windows()
      $folders = @()
      $files = @()
      for ($i = 0; $i -lt $windows.Count; $i++) {
        $window = $windows.Item($i)
        if (!$window -or !$window.Document.Folder) { continue }
        $folders += $window.Document.Folder.Self.Path
        $selected = $window.Document.SelectedItems()
        for ($j = 0; $j -lt $selected.Count; $j++) {
          $files += $selected.Item($j).Path
        }
      }
      [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{
        session = $session; processes = $processes.Count; windows = $windows.Count
        folders = $folders; selected = $files
      }))`,
    ],
    { encoding: "utf8", timeout: 5000 },
  );
  return JSON.parse(output) as { selected: string[] };
}

export async function expectExplorerSelection(path: string) {
  await expect
    .poll(
      () => {
        const state = explorerState();
        const selected = state.selected.some(
          (item) => item.toLowerCase() === path.toLowerCase(),
        );
        if (selected || process.env.RUNNER_ENVIRONMENT !== "github-hosted")
          return selected;
        return state;
      },
      { timeout: 20000, message: `Explorer should select ${path}` },
    )
    .toBe(true);
}

// 托管运行器可能没有就绪的桌面。用另一目录中的文件先验证系统能打开窗口并读回选中项。
export async function checkExplorerSession(directory: string) {
  const control = join(directory, "control");
  await mkdir(control, { recursive: true });
  const file = join(control, "probe.txt");
  await writeFile(file, "Explorer selection control\n");
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference = 'Stop'
    Start-Process explorer.exe -ArgumentList ('/select,"' + $env:EXPLORER_PROBE + '"')`,
    ],
    { env: { ...process.env, EXPLORER_PROBE: file }, timeout: 5000 },
  );
  await expectExplorerSelection(file);
}
