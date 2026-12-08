import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"

const windows = process.platform === "win32"
const windowsRoot = process.env.SystemRoot ?? "C:\\Windows"

export function workspaceShell() {
  return windows ? path.join(windowsRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "/bin/sh"
}

export async function workspaceCwd(root: string, cwd: string) {
  const [canonicalRoot, canonicalCwd] = await Promise.all([realpath(root), realpath(cwd)])
  const relative = path.relative(canonicalRoot, canonicalCwd)
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
    throw new Error("Working directory is outside the project: " + cwd)
  return canonicalCwd
}

function executor() {
  if (!windows && process.platform !== "linux") throw new Error("Workspace commands are unavailable on " + process.platform)
  if (process.arch !== "x64" && process.arch !== "arm64") throw new Error("Unsupported sandbox architecture: " + process.arch)
  const name = windows ? "wxc-exec.exe" : "lxc-exec"
  const packaged = path.join(path.dirname(process.execPath), "sandbox", name)
  if (existsSync(packaged)) return packaged
  const manifest = createRequire(import.meta.url).resolve("@microsoft/mxc-sdk/package.json")
  return path.join(path.dirname(manifest), "bin", process.arch, name)
}

interface LocalServer {
  readonly program: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly writable: boolean
}

function quoteProgramArgument(value: string) {
  if (!windows) return "'" + value.replaceAll("'", "'\\''") + "'"
  return '"' + value.replace(/(\\*)"/g, (_, slashes: string) => slashes + slashes + '\\"').replace(/\\+$/, slashes => slashes + slashes) + '"'
}

const powerShellUtf8 = "[Console]::OutputEncoding = $OutputEncoding = [System.Text.UTF8Encoding]::new($false)"
const workspaceCommandFile = "command.txt"

export async function workspaceCommand(root: string, cwd: string, command: string | LocalServer) {
  const program = executor()
  const canonicalRoot = await realpath(root)
  const canonicalCwd = await workspaceCwd(canonicalRoot, cwd)
  await access(program)
  const privateDirectory = await mkdtemp(path.join(tmpdir(), "concorde-command-"))
  const dispose = () => rm(privateDirectory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
    .catch((error) => console.warn("Failed to clean up workspace command files:", error))
  try {
    const scratch = path.join(privateDirectory, "work")
    await mkdir(scratch, { mode: 0o700 })
    const system32 = path.join(windowsRoot, "System32")
    const shell = workspaceShell()
    const readonlyPaths = windows
      ? [system32, ...["Microsoft.NET", "assembly", "WinSxS"].map(name => path.join(windowsRoot, name))].filter(existsSync)
      : []
    const toolDirs: string[] = []
    if (windows && process.env.ProgramFiles) {
      for (const name of ["Git", "nodejs", "dotnet"]) {
        const directory = path.join(process.env.ProgramFiles, name)
        if (existsSync(directory)) {
          readonlyPaths.push(directory)
          toolDirs.push(name === "Git" ? path.join(directory, "cmd") : directory)
        }
      }
    }
    const commandPrompt = path.join(system32, "cmd.exe")
    const commandLine = typeof command !== "string"
      ? (windows ? "" : "exec ") + [command.program, ...command.args].map(quoteProgramArgument).join(" ")
      : windows
      ? workspacePowerShell(commandPrompt, shell)
      : command
    if (windows && typeof command === "string") {
      await writeFile(path.join(scratch, workspaceCommandFile), powerShellUtf8 + "\n" + command, { flag: "wx" })
    }
    const env = windows ? [
      "SystemRoot=" + windowsRoot, "WINDIR=" + windowsRoot, "SystemDrive=" + path.parse(windowsRoot).root.slice(0, 2),
      ...["LOCALAPPDATA", "APPDATA", "USERPROFILE", "TEMP", "TMP"].map(key => key + "=" + scratch),
      "COMSPEC=" + commandPrompt, "PATH=" + [system32, path.dirname(shell), ...toolDirs].join(";"),
    ] : ["PATH=/usr/local/bin:/usr/bin:/bin", "LANG=C.UTF-8", "HOME=" + scratch, "TMPDIR=" + scratch]
    if (windows && typeof command === "string") {
      env.push("CONCORDE_WORKSPACE_COMMAND_FILE=" + path.join(scratch, workspaceCommandFile))
    }
    if (typeof command !== "string") {
      for (const [key, value] of Object.entries(command.env)) {
        if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(key)) throw new Error("Invalid MCP environment name")
        if (!env.some((entry) => entry.slice(0, entry.indexOf("=")).toUpperCase() === key.toUpperCase()))
          env.push(key + "=" + value)
      }
    }
    const writable = typeof command === "string" || command.writable
    if (!writable) readonlyPaths.push(canonicalRoot)
    const policy = {
      version: "1.0.0", containment: windows ? "processcontainer" : "bubblewrap",
      process: { commandLine, cwd: canonicalCwd, env, inheritDefaultEnv: false },
      filesystem: { readonlyPaths, readwritePaths: writable ? [canonicalRoot, scratch] : [scratch] },
      ...(windows ? { ui: { disable: false } } : {}),
    }
    const config = path.join(privateDirectory, "policy.json")
    await writeFile(config, JSON.stringify(policy), { mode: 0o600, flag: "wx" })
    return { program, args: ["--config", config], cwd: path.dirname(program), env: process.env, dispose }
  } catch (cause) {
    await dispose()
    throw cause
  }
}

function workspacePowerShell(commandPrompt: string, shell: string) {
  // Set the console code page before PowerShell initializes its providers.
  // Keep the user command out of cmd's parser and its command-line length limit.
  const script = "$file = $env:CONCORDE_WORKSPACE_COMMAND_FILE; $env:CONCORDE_WORKSPACE_COMMAND_FILE = $null; . ([ScriptBlock]::Create([IO.File]::ReadAllText($file)))"
  const launch = [shell, "-NoLogo", "-NoProfile", "-NonInteractive"].map(quoteProgramArgument).join(" ")
  return `${quoteProgramArgument(commandPrompt)} /d /s /c "chcp 65001>nul & ${launch} -Command "${script}""`
}
