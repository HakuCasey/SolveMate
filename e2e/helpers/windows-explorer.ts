import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "../desktop-fixture";

// 只检查目标目录的窗口。系统可能隐藏扩展名，通过该目录的 Shell 条目取得显示名和完整路径。
function explorerSelection(path: string) {
  const output = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-MTA",
      "-Command",
      `$ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
      $shell = New-Object -ComObject Shell.Application
      $windows = $shell.Windows()
      $result = @{ folder = $null; selected = @(); items = @() }
      for ($i = 0; $i -lt $windows.Count; $i++) {
        $window = $windows.Item($i)
        if (!$window) { continue }
        $view = $window.Document
        if (!$view.Folder -or $view.Folder.Self.Path -ne $env:EXPLORER_FOLDER) { continue }
        $result.folder = $view.Folder.Self.Path
        foreach ($file in $view.SelectedItems()) { $result.selected += $file.Path }
        if ($result.selected.Count) { break }
        $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$window.HWND)
        $filter = [System.Windows.Automation.PropertyCondition]::new(
          [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
          [System.Windows.Automation.ControlType]::ListItem)
        $items = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $filter)
        foreach ($item in $items) {
          $name = $item.Current.Name
          $selected = $item.GetCurrentPropertyValue([System.Windows.Automation.SelectionItemPattern]::IsSelectedProperty)
          $result.items += @{ name = $name; selected = $selected }
          if ($selected -ne $true) { continue }
          $matchesByName = @($view.Folder.Items() | Where-Object { $_.Name -eq $name -or [IO.Path]::GetFileName($_.Path) -eq $name })
          if ($matchesByName.Count -eq 1) { $result.selected += $matchesByName[0].Path }
        }
      }
      [Console]::WriteLine((ConvertTo-Json -Depth 4 -Compress -InputObject $result))`,
    ],
    {
      env: { ...process.env, EXPLORER_FOLDER: dirname(path) },
      encoding: "utf8",
      timeout: 8000,
    },
  );
  return JSON.parse(output) as {
    folder: string | null;
    items: unknown[];
    selected: string[];
  };
}

export async function expectExplorerDirectory(path: string) {
  await expect
    .poll(() => explorerSelection(path).folder?.toLowerCase(), {
      timeout: 20000,
    })
    .toBe(dirname(path).toLowerCase());
}

// 只在托管机上用独立目录做对照。能看到列表却未选中、选错或窗口没打开都不能跳过。
async function explorerControl(directory: string) {
  const control = join(directory, "control");
  await mkdir(control, { recursive: true });
  const file = join(control, "probe.txt");
  await writeFile(file, "Explorer control\n");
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
  await expectExplorerDirectory(file);
  const deadline = Date.now() + 10000;
  let state;
  do {
    state = explorerSelection(file);
    if (state.selected.length) break;
    await delay(500);
  } while (Date.now() < deadline);
  return state;
}

export async function expectExplorerSelection(path: string) {
  const deadline = Date.now() + 20000;
  let state;
  let listObserved = false;
  do {
    state = explorerSelection(path);
    if (
      state.selected.some((item) => item.toLowerCase() === path.toLowerCase())
    )
      return;
    if (state.selected.length || state.items.length) listObserved = true;
    await delay(500);
  } while (Date.now() < deadline);
  const control =
    process.env.RUNNER_ENVIRONMENT === "github-hosted" && state.folder
      ? await explorerControl(dirname(path))
      : null;
  if (
    !listObserved &&
    control?.folder &&
    !control.items.length &&
    !control.selected.length
  ) {
    const reason =
      "Explorer exposed no file list in either the Windows control or SolveMate window. File selection remains unverified.";
    console.warn("::warning::" + reason);
    test.skip(true, reason);
  }
  throw new Error(
    `Explorer did not select ${path}. Last state: ${JSON.stringify({ state, control })}`,
  );
}
