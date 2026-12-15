import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { expect } from "../desktop-fixture";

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
  return JSON.parse(output) as { selected: string[] };
}

export async function expectExplorerSelection(path: string) {
  await expect
    .poll(
      () => {
        const state = explorerSelection(path);
        return (
          state.selected.some(
            (item) => item.toLowerCase() === path.toLowerCase(),
          ) || state
        );
      },
      { timeout: 20000, message: `Explorer should select ${path}` },
    )
    .toBe(true);
}
