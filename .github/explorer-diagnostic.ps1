$ErrorActionPreference = 'Stop'
$session = (Get-Process -Id $PID).SessionId
Add-Type -Name Desktop -Namespace Probe -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr GetShellWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr GetForegroundWindow();
'@
Write-Output "::notice::Explorer OS=$([Environment]::OSVersion.Version) Session=$session Interactive=$([Environment]::UserInteractive) Shell=$([Probe.Desktop]::GetShellWindow())"
if (-not (Get-Process explorer -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session)) {
    Start-Process explorer.exe
}
$shell = New-Object -ComObject Shell.Application
function Measure-View($dir, $phase) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $last = ''
    $trace = @()
    $seen = $null
    do {
        foreach ($window in $shell.Windows()) {
            $view = $window.Document
            if ($view.Folder.Self.Path -ne $dir) { continue }
            if ($null -eq $seen) { $seen = $watch.ElapsedMilliseconds }
            $selection = @($view.SelectedItems() | ForEach-Object { [IO.Path]::GetFileName($_.Path) })
            $focus = [IO.Path]::GetFileName($view.FocusedItem.Path)
            $active = $window.HWND -eq [Probe.Desktop]::GetForegroundWindow().ToInt64()
            $state = "hwnd=$($window.HWND) active=$active count=$($view.Folder.Items().Count) focused=$focus selected=$selection"
            if ($last -ne $state) {
                $trace += "$($watch.ElapsedMilliseconds)ms $state"
                $last = $state
            }
        }
        Start-Sleep -Milliseconds 75
    } while ($watch.ElapsedMilliseconds -lt 6000 -and ($null -eq $seen -or $watch.ElapsedMilliseconds - $seen -lt 1600))
    Write-Output "::notice::Explorer $phase Shell=$([Probe.Desktop]::GetShellWindow()) $($trace -join ' -> ')"
}
foreach ($base in @($env:RUNNER_TEMP, $env:LOCALAPPDATA)) {
    $dir = (New-Item -Type Directory -Path (Join-Path $base ([guid]::NewGuid().ToString()))).FullName
    $files = @('first.txt', 'second.txt', 'control.txt')
    foreach ($file in $files) { Set-Content -LiteralPath (Join-Path $dir $file) -Value $file }
    try {
        foreach ($file in $files[0..1]) {
            python -c "import sys; sys.path.insert(0, 'apps/local/src/solvemate_local'); from system_paths import windows_reveal_file; windows_reveal_file(sys.argv[1])" (Join-Path $dir $file)
            Measure-View $dir "$($dir[0]) shell api $file"
        }
        foreach ($window in $shell.Windows()) {
            $view = $window.Document
            if ($view.Folder.Self.Path -eq $dir) {
                $view.SelectItem($view.Folder.ParseName('control.txt'), 29)
                break
            }
        }
        Measure-View $dir "$($dir[0]) explicit control.txt"
    } finally {
        foreach ($window in $shell.Windows()) {
            if ($window.Document.Folder.Self.Path -eq $dir) { $window.Quit() }
        }
        Remove-Item -LiteralPath $dir -Recurse -Force
    }
}
