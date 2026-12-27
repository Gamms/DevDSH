import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { win32 } from 'node:path';

function runAsync(command, args, options) {
  return new Promise(resolveRun => {
    execFile(command, args, options, (error, stdout, stderr) => {
      const status = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      resolveRun({ status, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error: error ?? undefined });
    });
  });
}

const PROBE = String.raw`$ErrorActionPreference='Stop'; [ordered]@{languageMode=[string]$ExecutionContext.SessionState.LanguageMode; consoleCodePage=[Console]::OutputEncoding.CodePage; outputCodePage=$OutputEncoding.CodePage; longPathsEnabled=[int](Get-ItemPropertyValue -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -ErrorAction SilentlyContinue)} | ConvertTo-Json -Compress`;

export function windowsPathFacts(paths = []) {
  return paths.map(({ kind, path }) => {
    const parts = String(path ?? '').replaceAll('/', '\\').split('\\').filter(Boolean);
    return { kind, length: String(path ?? '').length, long: String(path ?? '').length >= 240,
      reservedName: parts.some(part => /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(part)),
      trailingSpaceOrDot: parts.some(part => /[ .]$/u.test(part)) };
  });
}

// The report is an allowlist of diagnostics, never environment values, paths or logs.
export async function probeWindowsDiagnostics({ paths = [], scripts = [], platform = process.platform, run = runAsync } = {}) {
  const checks = [];
  let system = { languageMode: 'unknown', consoleCodePage: null, outputCodePage: null, longPathsEnabled: null };
  if (platform === 'win32') {
    const probe = await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', PROBE], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
    try {
      if (probe.status !== 0) throw new Error('probe');
      const p = JSON.parse(probe.stdout.replace(/^\uFEFF/u, ''));
      system = { languageMode: ['FullLanguage', 'ConstrainedLanguage', 'RestrictedLanguage', 'NoLanguage'].includes(p.languageMode) ? p.languageMode : 'unknown',
        consoleCodePage: Number.isInteger(p.consoleCodePage) ? p.consoleCodePage : null,
        outputCodePage: Number.isInteger(p.outputCodePage) ? p.outputCodePage : null,
        longPathsEnabled: [0, 1].includes(p.longPathsEnabled) ? p.longPathsEnabled === 1 : null };
    } catch { /* No raw stderr can enter a support export. */ }
    checks.push({ id: 'powershell-language', ok: system.languageMode === 'FullLanguage', detail: system.languageMode,
      hint: 'Учитывайте ограничения текущего режима PowerShell при выполнении скриптов.' });
    checks.push({ id: 'long-paths', ok: system.longPathsEnabled === true, detail: system.longPathsEnabled,
      hint: 'При отключённых длинных путях держите сборку и проект ближе к корню диска.' });
    checks.push({ id: 'console-encoding', ok: system.consoleCodePage === 65001, detail: system.consoleCodePage,
      hint: 'Сверьте кодировки вывода процесса и терминала.' });
  }
  const pathFacts = windowsPathFacts(paths);
  for (const p of pathFacts) checks.push({ id: `path-${p.kind}`, ok: !p.long && !p.reservedName && !p.trailingSpaceOrDot, detail: p,
    hint: 'Используйте короткий путь без CON/NUL/COM1/LPT1 и пробела или точки на конце имени.' });
  for (const script of scripts) {
    let bom = false;
    try { const bytes = await readFile(script); bom = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191; } catch { }
    checks.push({ id: 'powershell-utf8-bom', ok: bom, detail: win32.basename(script.replaceAll('/', '\\')),
      hint: 'Русские PS1 для Windows PowerShell 5.1 должны быть сохранены в UTF-8 с BOM.' });
  }
  return { schema: 'devdsh-windows-diagnostics/v1', platform, node: process.version, system, checks,
    ok: checks.every(check => check.ok), warningCount: checks.filter(check => !check.ok).length };
}

const report = await probeWindowsDiagnostics({
  paths: [{ kind: 'workspace', path: process.cwd() }],
  scripts: process.argv.slice(2).filter(file => /\.ps1$/i.test(file)),
})
console.log(JSON.stringify(report, null, 2))