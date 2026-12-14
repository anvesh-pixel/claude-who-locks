import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { WhoLocksNotes } from '../types'

// The line drawn under each tool row this mod explained, by tool_use_id.
// Change the shape tag if the stored value changes: it drops what an older
// version stored.
const notes = atom({ plugin: 'who-locks', key: 'notes' } as const, {} as WhoLocksNotes, {
  shape: 'notes-1',
})

const WATCHED = new Set(['Bash', 'PowerShell', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

// Error text that means "another process has this file open".
const LOCKED =
  /being used by another process|cannot access the file|sharing violation|WinError 32\b|\bEBUSY\b|resource busy or locked|device or resource busy|text file busy|\bETXTBSY\b|file is locked|unable to unlink old|\bEPERM\b[^\n]*\b(?:unlink|rename|rmdir|open|copyfile|scandir|lstat)\b|access to the path [^\n]* is denied/i

// Quoted text in an error message, which is where tools put the path.
const QUOTED = /'([^'\r\n]{2,400})'|"([^"\r\n]{2,400})"|‘([^’\r\n]{2,400})’/g

type Holder = { path: string; pid: number; name: string; title: string; service: string }

const KEEP = 60

const candidatePaths = (text: string, filePath: unknown): string[] => {
  const found: string[] = []
  if (typeof filePath === 'string' && filePath) found.push(filePath)
  for (const m of text.matchAll(QUOTED)) {
    // Python prints Windows paths with doubled backslashes.
    const raw = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\\\\/g, '\\').trim()
    const looksLikePath = /[\\/]/.test(raw) || /\.[a-z0-9]{1,8}$/i.test(raw)
    if (looksLikePath && !/^[a-z]+:\/\//i.test(raw) && !/\s{2,}/.test(raw)) found.push(raw)
  }
  return [...new Set(found)].slice(0, 6)
}

const toAbsolute = (p: string, cwd: string, isWindows: boolean): string => {
  let s = p
  if (isWindows) {
    const msys = /^\/([a-zA-Z])\/(.*)$/.exec(s) // Git Bash: /c/Users/... -> C:/Users/...
    if (msys) s = `${(msys[1] ?? '').toUpperCase()}:/${msys[2] ?? ''}`
    if (/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('\\\\')) return s
  } else if (s.startsWith('/')) {
    return s
  }
  return `${cwd.replace(/[\\/]+$/, '')}/${s.replace(/^\.[\\/]/, '')}`
}

// Windows: the Restart Manager API reports which processes have a file open.
// Paths go in as a JSON literal inside a single-quoted PowerShell string.
// PowerShell given a script on stdin (-Command -) reads it line by line and runs
// nothing of a multi-line one, and quotes inside -Command depend on how argv is
// joined. -EncodedCommand (UTF-16LE, base64) sidesteps both.
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const encodePs = (script: string): string => {
  const bytes: number[] = []
  for (let i = 0; i < script.length; i++) {
    const unit = script.charCodeAt(i)
    bytes.push(unit & 0xff, unit >> 8)
  }
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0)
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63)
    out += b === undefined ? '=' : B64.charAt((n >> 6) & 63)
    out += c === undefined ? '=' : B64.charAt(n & 63)
  }
  return out
}

const restartManagerScript = (paths: string[]): string => `
$ErrorActionPreference = 'Stop'
$paths = @(ConvertFrom-Json '${JSON.stringify(paths).replace(/'/g, "''")}')
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class WhoLocksRm {
  [StructLayout(LayoutKind.Sequential)]
  struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
    public int ApplicationType; public uint AppStatus; public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint h, int flags, string key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint h, uint nFiles, string[] files, uint nApps, RM_UNIQUE_PROCESS[] apps, uint nSvcs, string[] svcs);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint h, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[] info, ref uint reasons);
  public static List<string> Holders(string path) {
    var result = new List<string>();
    uint h;
    if (RmStartSession(out h, 0, Guid.NewGuid().ToString()) != 0) return result;
    try {
      if (RmRegisterResources(h, 1, new[] { path }, 0, null, 0, null) != 0) return result;
      uint needed = 0, count = 0, reasons = 0;
      int rc = RmGetList(h, out needed, ref count, null, ref reasons);
      if (rc == 234 && needed > 0) {
        var info = new RM_PROCESS_INFO[needed];
        count = needed;
        if (RmGetList(h, out needed, ref count, info, ref reasons) == 0)
          for (int i = 0; i < count; i++)
            result.Add(info[i].Process.dwProcessId + "|" + info[i].strAppName + "|" + info[i].strServiceShortName);
      }
    } finally { RmEndSession(h); }
    return result;
  }
}
'@
$out = foreach ($p in $paths) {
  if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { continue }
  $full = (Resolve-Path -LiteralPath $p).ProviderPath
  foreach ($row in [WhoLocksRm]::Holders($full)) {
    $id, $app, $svc = $row -split '\\|', 3
    $proc = Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue
    [pscustomobject]@{
      path = $full; pid = [int]$id; service = $svc
      name = if ($proc) { $proc.ProcessName + '.exe' } else { $app }
      title = if ($proc -and $proc.MainWindowTitle) { $proc.MainWindowTitle } else { '' }
    }
  }
}
ConvertTo-Json -Compress -InputObject @($out)
`

const holdersOnWindows = async ($: EngineInterface, paths: string[]): Promise<Holder[]> => {
  const ran = await $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePs(restartManagerScript(paths))], {
    timeoutMs: 20000,
  })
  const text = ran.stdout.trim()
  if (ran.exitCode !== 0 || !text.startsWith('[')) return []
  const rows = JSON.parse(text) as Holder[]
  return rows.filter(r => r && typeof r.pid === 'number')
}

// macOS and Linux: lsof prints p<pid>, c<command>, n<name> lines.
const holdersOnUnix = async ($: EngineInterface, paths: string[]): Promise<Holder[]> => {
  const ran = await $.process.run(['lsof', '-F', 'pcn', '--', ...paths], { timeoutMs: 15000 })
  const out: Holder[] = []
  let pid = 0
  let name = ''
  for (const line of ran.stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('c')) name = line.slice(1)
    else if (line.startsWith('n') && pid) out.push({ path: line.slice(1), pid, name, title: '', service: '' })
  }
  return out
}

const baseName = (p: string) => p.split(/[\\/]/).pop() || p

const describe = (h: Holder) =>
  `${h.name} (PID ${h.pid}${h.title ? `, window "${h.title.slice(0, 60)}"` : ''}${h.service ? `, service ${h.service}` : ''})`

export const register: Register = on => {
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    // A failed call only: one that succeeds can print these words too (a grep, a log).
    if (!WATCHED.has(e.tool) || ran.deny !== undefined || ran.isError !== true) return ran

    const text = ran.text ?? ''
    if (!LOCKED.test(text)) return ran

    const input = e as { file_path?: unknown; notebook_path?: unknown }
    const raw = candidatePaths(text, input.file_path ?? input.notebook_path)
    if (raw.length === 0) return ran

    const { platform } = await $.session.info()
    const isWindows = platform === 'windows'
    const cwd = await $.session.cwd()
    const paths = raw.map(p => toAbsolute(p, cwd, isWindows))

    const holders = isWindows ? await holdersOnWindows($, paths) : await holdersOnUnix($, paths)

    let line: string
    let advice: string
    const [first] = holders
    if (first) {
      const who = [...new Set(holders.map(describe))].join(', ')
      line = `who-locks: ${baseName(first.path)} is held open by ${who}`
      advice =
        `who-locks: ${first.path} is held open by ${who}. The file is locked, not missing or protected: ` +
        `retrying, deleting or recreating it fails the same way. Ask the user to close ${first.name}, ` +
        `or stop PID ${first.pid} only if this session started that process, then retry.`
    } else {
      line = `who-locks: no process holds ${baseName(paths[0] ?? '')} now`
      advice =
        `who-locks: no process holds ${paths.join(', ')} right now. The lock was brief (antivirus, the search ` +
        `indexer, a build that just ended) or belongs to a process this user cannot inspect. Retry once before trying anything else.`
    }

    await update($, notes, all => {
      const merged = { ...all, [e.tool_use_id ?? '']: line }
      const keys = Object.keys(merged)
      for (const k of keys.slice(0, Math.max(0, keys.length - KEEP))) delete merged[k]
      return merged
    })

    return { ...ran, context: [...(ran.context ?? []), advice] }
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const line = (await read($, notes))[e.props.tool_use_id]
    if (!line) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const row = await next(e)

    return (
      <Box flexDirection="column">
        {row}
        <Box paddingLeft={2}>
          <Text color="warning">{line}</Text>
        </Box>
      </Box>
    )
  })
}
