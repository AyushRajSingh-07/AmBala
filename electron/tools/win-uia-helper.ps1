param()

$ErrorActionPreference = 'Stop'

# Ensure UTF-8 JSON I/O without BOM
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class WinUiaNative {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);

    [DllImport("user32.dll")]
    public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
}
"@

function Write-JsonResult($obj) {
    $json = $obj | ConvertTo-Json -Depth 8 -Compress
    [Console]::Out.WriteLine($json)
}

function Get-VisibleWindows {
    $results = New-Object System.Collections.Generic.List[object]
    $selfPid = [int]$PID
    $cb = [WinUiaNative+EnumWindowsProc]{
        param([IntPtr]$hWnd, [IntPtr]$lParam)
        if (-not [WinUiaNative]::IsWindowVisible($hWnd)) { return $true }
        $len = [WinUiaNative]::GetWindowTextLength($hWnd)
        if ($len -le 0) { return $true }
        $sb = New-Object System.Text.StringBuilder ($len + 1)
        [WinUiaNative]::GetWindowText($hWnd, $sb, $sb.Capacity) | Out-Null
        $title = $sb.ToString().Trim()
        if ([string]::IsNullOrWhiteSpace($title)) { return $true }
        if ($title -eq 'Program Manager' -or $title -eq 'Default IME' -or $title -eq 'MSCTFIME UI') { return $true }

        $procId = [uint32]0
        [WinUiaNative]::GetWindowThreadProcessId($hWnd, [ref]$procId) | Out-Null
        if ($procId -eq 0 -or [int]$procId -eq $selfPid) { return $true }

        try {
            $proc = Get-Process -Id ([int]$procId) -ErrorAction SilentlyContinue
            if (-not $proc) { return $true }
            $pname = $proc.ProcessName
            if ($pname -eq 'TextInputHost' -or $pname -eq 'ShellExperienceHost' -or $pname -eq 'ApplicationFrameHost') {
                # For UWP apps hosted inside ApplicationFrameHost (like Windows 11 Calculator),
                # resolve the actual child CoreWindow process when possible!
                if ($pname -eq 'ApplicationFrameHost') {
                    try {
                        $rootEl = [System.Windows.Automation.AutomationElement]::FromHandle($hWnd)
                        $cond = New-Object System.Windows.Automation.PropertyCondition(
                            [System.Windows.Automation.AutomationElement]::ClassNameProperty,
                            'Windows.UI.Core.CoreWindow'
                        )
                        $core = $rootEl.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
                        if ($null -ne $core) {
                            $corePid = $core.Current.ProcessId
                            $coreProc = Get-Process -Id $corePid -ErrorAction SilentlyContinue
                            if ($coreProc) {
                                $pname = $coreProc.ProcessName
                                $procId = [uint32]$corePid
                            }
                        }
                    } catch {
                        # Keep ApplicationFrameHost fallback
                    }
                } else {
                    return $true
                }
            }

            $rect = New-Object WinUiaNative+RECT
            [WinUiaNative]::GetWindowRect($hWnd, [ref]$rect) | Out-Null
            $w = $rect.Right - $rect.Left
            $h = $rect.Bottom - $rect.Top
            if ($w -lt 80 -or $h -lt 50) { return $true }

            $results.Add([ordered]@{
                hwnd = $hWnd.ToInt64()
                pid = [int]$procId
                processName = $pname
                title = $title
                bounds = [ordered]@{
                    x = $rect.Left
                    y = $rect.Top
                    width = $w
                    height = $h
                }
            })
        } catch {
            # Skip inaccessible windows
        }
        return $true
    }
    [WinUiaNative]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
    return $results
}

function Find-TargetWindow([long]$hwnd, [string]$processName) {
    $windows = Get-VisibleWindows
    if ($hwnd -gt 0) {
        $byHwnd = $windows | Where-Object { $_.hwnd -eq $hwnd } | Select-Object -First 1
        if ($byHwnd) { return $byHwnd }
    }
    if (-not [string]::IsNullOrWhiteSpace($processName)) {
        $targetLower = $processName.ToLowerInvariant()
        $byProc = $windows | Where-Object { $_.processName.ToLowerInvariant() -eq $targetLower } | Select-Object -First 1
        if ($byProc) { return $byProc }
        # Also match title containing target (e.g. Calculator)
        $byTitle = $windows | Where-Object { $_.title.ToLowerInvariant().Contains($targetLower) } | Select-Object -First 1
        if ($byTitle) { return $byTitle }
    }
    return $null
}

function Focus-Window([long]$hwnd) {
    $ptr = [IntPtr]$hwnd
    if ([WinUiaNative]::IsIconic($ptr)) {
        [WinUiaNative]::ShowWindow($ptr, 9) | Out-Null
    }
    [WinUiaNative]::SetForegroundWindow($ptr) | Out-Null
}

function Inspect-WindowControls([long]$hwnd, [int]$maxControls) {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd)
    if ($null -eq $root) {
        throw "Could not obtain UI Automation root element for window."
    }

    $interactiveTypes = @(
        'Button', 'MenuItem', 'Edit', 'Document', 'CheckBox', 'RadioButton',
        'ComboBox', 'ListItem', 'TabItem', 'Hyperlink', 'Slider', 'Spinner',
        'SplitButton', 'TreeItem', 'Text'
    )

    $controls = New-Object System.Collections.Generic.List[object]
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $queue = New-Object System.Collections.Generic.Queue[object]
    $queue.Enqueue(@{ el = $root; depth = 0 })

    while ($queue.Count -gt 0 -and $controls.Count -lt $maxControls) {
        $node = $queue.Dequeue()
        $el = $node.el
        $depth = $node.depth
        if ($depth -gt 12) { continue }

        if ($depth -gt 0) {
            try {
                $cur = $el.Current
                $ct = $cur.ControlType.ProgrammaticName -replace '^ControlType\.', ''
                $name = ($cur.Name + '').Trim()
                $aid = ($cur.AutomationId + '').Trim()
                $isOffscreen = $cur.IsOffscreen

                if (($interactiveTypes -contains $ct) -and (-not $isOffscreen) -and ($name -ne '' -or $aid -ne '')) {
                    $supported = New-Object System.Collections.Generic.List[string]
                    foreach ($p in $el.GetSupportedPatterns()) {
                        $pn = $p.ProgrammaticName -replace 'PatternIdentifiers\.Pattern$', ''
                        if ($pn -in @('Invoke', 'Value', 'Toggle', 'ExpandCollapse', 'SelectionItem', 'LegacyIAccessible')) {
                            $supported.Add($pn)
                        }
                    }

                    $rect = $cur.BoundingRectangle
                    $valueText = $null
                    if ($supported -contains 'Value') {
                        try {
                            $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
                            $valueText = ($vp.Current.Value + '')
                        } catch { }
                    }

                    if ($ct -ne 'Text' -or $aid -eq 'CalculatorResults' -or $aid -eq 'CalculatorExpression' -or $name.StartsWith('Display is')) {
                        $controls.Add([ordered]@{
                            name = $name
                            automationId = $aid
                            controlType = $ct
                            isEnabled = [bool]$cur.IsEnabled
                            patterns = $supported
                            value = $valueText
                            bounds = [ordered]@{
                                x = if ([double]::IsInfinity($rect.X) -or [double]::IsNaN($rect.X)) { 0 } else { [int][Math]::Round($rect.X) }
                                y = if ([double]::IsInfinity($rect.Y) -or [double]::IsNaN($rect.Y)) { 0 } else { [int][Math]::Round($rect.Y) }
                                width = if ([double]::IsInfinity($rect.Width) -or [double]::IsNaN($rect.Width)) { 0 } else { [int][Math]::Round($rect.Width) }
                                height = if ([double]::IsInfinity($rect.Height) -or [double]::IsNaN($rect.Height)) { 0 } else { [int][Math]::Round($rect.Height) }
                            }
                        })
                    }
                }
            } catch {
                # Element may have vanished during inspection
            }
        }

        try {
            $child = $walker.GetFirstChild($el)
            while ($null -ne $child -and $controls.Count -lt $maxControls) {
                $queue.Enqueue(@{ el = $child; depth = $depth + 1 })
                $child = $walker.GetNextSibling($child)
            }
        } catch {
            # Ignore subtree errors
        }
    }

    return $controls
}

function Find-ControlElement([long]$hwnd, [string]$automationId, [string]$name, [string]$controlType) {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd)
    if ($null -eq $root) { return $null }

    $aidTrim = if ($automationId) { $automationId.Trim() } else { '' }
    $nameTrim = if ($name) { $name.Trim() } else { '' }
    $ctTrim = if ($controlType) { $controlType.Trim() } else { '' }

    # Fast, unlimited-depth UIA AutomationId match (works reliably on UWP/WinUI/WPF/Win32)
    if ($aidTrim -ne '') {
        try {
            $aidCond = New-Object System.Windows.Automation.PropertyCondition(
                [System.Windows.Automation.AutomationElement]::AutomationIdProperty,
                $aidTrim
            )
            $foundByAid = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $aidCond)
            if ($null -ne $foundByAid) { return $foundByAid }
        } catch { }
    }

    # Exact Name match (case-insensitive via PropertyConditionFlags.IgnoreCase)
    if ($nameTrim -ne '') {
        try {
            $nameCond = New-Object System.Windows.Automation.PropertyCondition(
                [System.Windows.Automation.AutomationElement]::NameProperty,
                $nameTrim,
                [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase
            )
            $foundByName = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $nameCond)
            if ($null -ne $foundByName) { return $foundByName }
        } catch { }
    }

    # ControlViewWalker fallback (handles unusual accessibility trees)
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $queue = New-Object System.Collections.Generic.Queue[object]
    $queue.Enqueue(@{ el = $root; depth = 0 })

    $fallback = $null
    $nameLower = $nameTrim.ToLowerInvariant()
    $aidLower = $aidTrim.ToLowerInvariant()
    $ctLower = $ctTrim.ToLowerInvariant()

    while ($queue.Count -gt 0) {
        $node = $queue.Dequeue()
        $el = $node.el
        $depth = $node.depth
        if ($depth -gt 12) { continue }

        if ($depth -gt 0) {
            try {
                $cur = $el.Current
                $elAid = ($cur.AutomationId + '').Trim().ToLowerInvariant()
                $elName = ($cur.Name + '').Trim().ToLowerInvariant()
                $elCt = ($cur.ControlType.ProgrammaticName -replace '^ControlType\.', '').ToLowerInvariant()

                if ($aidLower -ne '' -and $elAid -eq $aidLower) {
                    if ($ctLower -eq '' -or $elCt -eq $ctLower) {
                        return $el
                    }
                    $fallback = $el
                }
                if ($nameLower -ne '' -and $elName -eq $nameLower) {
                    if ($ctLower -eq '' -or $elCt -eq $ctLower) {
                        return $el
                    }
                    if ($null -eq $fallback) { $fallback = $el }
                }
            } catch { }
        }

        try {
            $child = $walker.GetFirstChild($el)
            while ($null -ne $child) {
                $queue.Enqueue(@{ el = $child; depth = $depth + 1 })
                $child = $walker.GetNextSibling($child)
            }
        } catch { }
    }

    return $fallback
}

try {
    $rawInput = [Console]::In.ReadToEnd()
    if ([string]::IsNullOrWhiteSpace($rawInput)) {
        Write-JsonResult @{ ok = $false; error = 'Empty request payload.' }
        exit 0
    }
    $req = $rawInput | ConvertFrom-Json
    $op = ($req.op + '')

    if ($op -eq 'list_windows') {
        $wins = Get-VisibleWindows
        Write-JsonResult @{ ok = $true; windows = $wins }
        exit 0
    }

    if ($op -eq 'inspect_app') {
        $target = Find-TargetWindow -hwnd ([long]($req.hwnd)) -processName ($req.processName + '')
        if ($null -eq $target) {
            Write-JsonResult @{ ok = $false; error = 'Target application window is not open or not visible.' }
            exit 0
        }
        $max = if ($req.maxControls) { [Math]::Min(220, [Math]::Max(20, [int]$req.maxControls)) } else { 140 }
        $controls = Inspect-WindowControls -hwnd $target.hwnd -maxControls $max
        $interactiveCount = ($controls | Where-Object { $_.controlType -ne 'Text' }).Count
        $readout = ($controls | Where-Object { $_.automationId -eq 'CalculatorResults' -or $_.name.StartsWith('Display is') } | Select-Object -First 1)
        Write-JsonResult @{
            ok = $true
            window = $target
            controls = $controls
            interactiveCount = $interactiveCount
            accessibilityAvailable = ($interactiveCount -ge 1)
            displayText = if ($readout) { $readout.name } else { $null }
        }
        exit 0
    }

    if ($op -eq 'execute_action') {
        $target = Find-TargetWindow -hwnd ([long]($req.hwnd)) -processName ($req.processName + '')
        if ($null -eq $target) {
            Write-JsonResult @{ ok = $false; error = 'Target application window is no longer open.' }
            exit 0
        }

        Focus-Window -hwnd $target.hwnd
        Start-Sleep -Milliseconds 120

        $actionType = ($req.actionType + '')
        if ($actionType -eq 'click_point') {
            $cx = [int]$req.x
            $cy = [int]$req.y
            $b = $target.bounds
            if ($cx -lt $b.x -or $cx -gt ($b.x + $b.width) -or $cy -lt $b.y -or $cy -gt ($b.y + $b.height)) {
                Write-JsonResult @{ ok = $false; error = 'Screen click coordinates are outside the target application window bounds.' }
                exit 0
            }
            [WinUiaNative]::SetCursorPos($cx, $cy) | Out-Null
            Start-Sleep -Milliseconds 40
            [WinUiaNative]::mouse_event([WinUiaNative]::MOUSEEVENTF_LEFTDOWN, $cx, $cy, 0, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 40
            [WinUiaNative]::mouse_event([WinUiaNative]::MOUSEEVENTF_LEFTUP, $cx, $cy, 0, [UIntPtr]::Zero)
            Write-JsonResult @{ ok = $true; method = 'screen_click'; x = $cx; y = $cy }
            exit 0
        }

        $el = Find-ControlElement -hwnd $target.hwnd -automationId ($req.automationId + '') -name ($req.name + '') -controlType ($req.controlType + '')
        if ($null -eq $el) {
            Write-JsonResult @{ ok = $false; error = "Control '$($req.name)' was not found in $($target.title)." }
            exit 0
        }

        if ($actionType -eq 'set_value') {
            $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $vp.SetValue([string]$req.value)
            Write-JsonResult @{ ok = $true; method = 'uia_value'; name = $el.Current.Name }
            exit 0
        }

        # Invoke / Toggle / Select / ExpandCollapse via UIA patterns
        $invoked = $false
        $usedPattern = ''
        foreach ($pat in $el.GetSupportedPatterns()) {
            $pn = $pat.ProgrammaticName -replace 'PatternIdentifiers\.Pattern$', ''
            if ($pn -eq 'Invoke') {
                $p = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
                $p.Invoke()
                $invoked = $true
                $usedPattern = 'Invoke'
                break
            }
        }
        if (-not $invoked) {
            foreach ($pat in $el.GetSupportedPatterns()) {
                $pn = $pat.ProgrammaticName -replace 'PatternIdentifiers\.Pattern$', ''
                if ($pn -eq 'Toggle') {
                    $p = $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
                    $p.Toggle()
                    $invoked = $true
                    $usedPattern = 'Toggle'
                    break
                } elseif ($pn -eq 'SelectionItem') {
                    $p = $el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
                    $p.Select()
                    $invoked = $true
                    $usedPattern = 'SelectionItem'
                    break
                } elseif ($pn -eq 'ExpandCollapse') {
                    $p = $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
                    $p.Expand()
                    $invoked = $true
                    $usedPattern = 'ExpandCollapse'
                    break
                }
            }
        }

        if (-not $invoked) {
            Write-JsonResult @{ ok = $false; error = "Control '$($el.Current.Name)' does not support UIA Invoke/Toggle/Select/Expand patterns." }
            exit 0
        }

        Start-Sleep -Milliseconds 140
        $displayText = $null
        for ($retry = 0; $retry -lt 3; $retry++) {
            $readout = Find-ControlElement -hwnd $target.hwnd -automationId 'CalculatorResults' -name '' -controlType 'Text'
            if ($readout) {
                $candidate = ($readout.Current.Name + '').Trim()
                if ($candidate -ne '') {
                    $displayText = $candidate
                    break
                }
            }
            Start-Sleep -Milliseconds 100
        }

        Write-JsonResult @{
            ok = $true
            method = "uia_$usedPattern"
            name = $el.Current.Name
            displayText = $displayText
        }
        exit 0
    }

    if ($op -eq 'read_display') {
        $target = Find-TargetWindow -hwnd ([long]($req.hwnd)) -processName ($req.processName + '')
        if ($null -eq $target) {
            Write-JsonResult @{ ok = $false; error = 'Target application window is not open or not visible.' }
            exit 0
        }
        $readout = Find-ControlElement -hwnd $target.hwnd -automationId 'CalculatorResults' -name '' -controlType 'Text'
        if ($null -eq $readout) {
            Write-JsonResult @{ ok = $false; error = 'Could not locate Calculator display text via UI Automation.' }
            exit 0
        }
        Write-JsonResult @{ ok = $true; displayText = ($readout.Current.Name + '').Trim() }
        exit 0
    }

    Write-JsonResult @{ ok = $false; error = "Unsupported UIA operation: $op" }
} catch {
    Write-JsonResult @{ ok = $false; error = $_.Exception.Message }
}
