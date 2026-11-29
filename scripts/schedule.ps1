# Batch collection on a Windows schedule: every 5 minutes, `pnpm collect --batch 5`
# reads the five sources left alone the longest. A manual `pnpm collect` and
# this task share one lock, so they never run at once.
#
#   pnpm schedule:install   creates or replaces the task
#   pnpm schedule:remove    deletes it
#
# The task runs in your session through `conhost --headless`, so no console
# window flashes. Output of the last run goes to data\collect.log.
param([Parameter(Mandatory)][ValidateSet("install", "remove")][string]$Command)

$ErrorActionPreference = "Stop"
# Windows PowerShell writes in the console's OEM code page; the messages are Russian.
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$taskPath = "\Worklooker\"
$taskName = "collect"
$intervalMinutes = 5
$batch = 5  # also in scripts\collect-batch.cmd

if ($Command -eq "remove") {
  if (Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $taskName -TaskPath $taskPath -Confirm:$false
    Write-Output "Задача $taskPath$taskName удалена."
  } else {
    Write-Output "Задачи $taskPath$taskName нет."
  }
  exit 0
}

$root = Split-Path -Parent $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "node не найден в PATH." }
if (-not (Test-Path (Join-Path $root "node_modules\tsx\dist\cli.mjs"))) { throw "Не найден tsx. Выполните pnpm install." }

# conhost --headless loses nested quotes, so the task runs a launcher by a relative path.
$action = New-ScheduledTaskAction -Execute "conhost.exe" -Argument "--headless scripts\collect-batch.cmd" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes $intervalMinutes)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskName $taskName -TaskPath $taskPath -Action $action -Trigger $trigger -Settings $settings -Description "Worklooker: сбор вакансий порциями по $batch источников" -Force | Out-Null
# The trigger's start time has passed by now, so its first run would wait a whole interval.
Start-ScheduledTask -TaskName $taskName -TaskPath $taskPath
Write-Output "Задача ${taskPath}${taskName}: каждые $intervalMinutes мин собирает до $batch источников. Журнал последнего запуска: data\collect.log."
