<p align="center"><img src="docs/banner.svg" width="100%" alt="Who Locks: finds who's sitting on your file"></p>

# who-locks

A [Claude Code](https://claude.com/claude-code) mod for "file in use" errors. When a delete, edit, move or build fails because another program has the file open, who-locks finds out which program it is and tells both you and Claude.

![who-locks naming the process that holds build.log open](docs/screenshot.png)

*Real session: a background PowerShell process held `build.log` open, and Claude was asked to delete the file.*

Without it, Claude only sees `Device or resource busy` or `being used by another process`, and tends to guess: it retries, reaches for `rm -f`, renames the file or stops processes. With it, Claude gets the program's name and PID and asks you to close it. Claude is told to stop the process itself only if this session started it.

## Requirements

- Claude Code with mod support (built and tested on 2.1.346)
- Windows: nothing extra (uses Windows PowerShell 5.1, which ships with Windows)
- macOS / Linux: `lsof`

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install who-locks --marketplace anvesh-pixel/claude-who-locks
```

Answer `y` to add the marketplace, then choose a scope (user installs it for every session).

From a shell:

```bash
claude plugin install who-locks --marketplace anvesh-pixel/claude-who-locks
```

In the desktop app, where `/plugin` doesn't run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `anvesh-pixel/claude-who-locks`, then **Add plugin**.

## What it does

- Looks only at **failed** `Bash`, `PowerShell`, `Edit`, `Write`, `MultiEdit` and `NotebookEdit` calls. A call that succeeds is never touched, whatever it prints.
- Recognises lock errors from Windows, Git Bash, PowerShell, .NET, Node, Python, git and npm: `being used by another process`, `sharing violation`, `WinError 32`, `EBUSY`, `resource busy or locked`, `Device or resource busy`, `Text file busy`, `unable to unlink old`, `EPERM` on unlink or rename, and similar.
- Takes the file paths from the error text (the quoted paths) or from the Edit or Write call itself.
- Asks the operating system who holds them:
  - **Windows:** the Restart Manager API (`rstrtmgr.dll`, which installers use to find the apps they must close). No admin rights needed.
  - **macOS / Linux:** `lsof`.
- Draws one line under the failed tool call, for example `who-locks: build.log is held open by EXCEL.EXE (PID 4120, window "build.log - Excel")`.
- Tells Claude the file is locked, not missing or protected, so retrying or recreating it fails the same way, and to ask you to close the program.

If nothing holds the file by the time it looks, the lock was brief (antivirus, the search indexer, a build that just ended). It says so, and Claude is told to retry once.

## Limits

- Restart Manager reports processes your account can see. A process that runs as another user or as a service may be missing, or show without a window title.
- Only paths in the error text or in the Edit/Write call are checked. An error that names no file gets no note.
- Tested on Windows 11. The macOS/Linux path (`lsof`) is written but not yet tested.
- No network access, no API keys, and nothing kept after the session.

## Develop

```bash
git clone https://github.com/anvesh-pixel/claude-who-locks
cd claude-who-locks
claude plugin validate .
claude plugin test .
claude --plugin-dir .
```

## License

MIT

---

Made by [Anveshh](https://github.com/anvesh-pixel). See my other little helpers there.
