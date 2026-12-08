# Concorde 桌面端

Windows 桌面端使用 Electron，安装包内含 Core 和命令沙箱。安装、远程连接与完整构建步骤见[项目指南](../../README.md)。

## 开发与打包

在仓库根目录安装依赖并启动桌面开发环境。

```sh
bun install --frozen-lockfile
bun run dev:desktop
```

正式打包时先按项目指南编译同一目标平台的 Core，再依次运行以下命令。

```sh
bun run --cwd packages/desktop build
bun run --cwd packages/desktop pack
```

- `build` 将主进程、预加载脚本和界面编译到 `packages/desktop/out/`。
- `preview` 从 `packages/cli/dist/` 运行对应目标的 Core。
- `pack` 从 `packages/cli/dist/` 读取对应目标的 Core 和沙箱，从[图标源目录](icons/README.md)读取桌面图标，并将目标安装包写入仓库根目录的 `dist/desktop/`。Windows x64 当前用户安装包的文件名为 `Concorde-win-x64-<版本>.exe`。
- `OPENCODE_TARGET` 指定构建目标，如 `windows-x64`。`OPENCODE_VERSION` 指定发行版本。Windows 的 `pack` 使用随包 Core 的版本，显式指定的版本必须一致。开发、测试和正式渠道分别使用 `dev`、`beta` 和 `latest`（或 `prod`），由 `OPENCODE_CHANNEL` 选择。

## Startup benchmark

`perf/startup.bench.ts` times a launch with [strobe](https://github.com/anomalyco/strobe), from process spawn to what a
person waits for, in pairs of launches of two builds with an interval per case. Every launch runs in a private home
(its own `%APPDATA%`, XDG folders, database, config and service registration, the developer's `OPENCODE_*`, `OTEL_*`
and `SENTRY_*` environment removed), so it never touches the developer's app, profile or live service.

| Case                            | Launch                                                                              | Ends on      |
| ------------------------------- | ----------------------------------------------------------------------------------- | ------------ |
| launch to Home                  | Profile kept from earlier launches; the service already runs, from the bundled CLI. | Home         |
| launch to a restored tab        | Profile kept; the first launch's onboarding draft is restored.                      | The composer |
| launch to Home, service stopped | Profile kept; the desktop spawns its service.                                       | Home         |
| first launch                    | No profile or GPU shader caches: right after an install, onboarding opens a draft.  | The composer |
| dev start to Home               | `bun dev:desktop` with Vite's caches and `out` deleted.                             | Home         |

```bash
# Compare packaged executables.
strobe bench perf/startup.bench.ts --target desktop --base exe:<old>/Concorde.exe --head exe:<new>/Concorde.exe

# The dev loop's cold start, dev against this checkout.
strobe bench perf/startup.bench.ts --target dev --base origin/dev --head .
```

strobe runs on Windows, macOS and Linux. Windows measures the most; on macOS a packaged launch needs a build whose bundle
id this account has never run (`packages/app/perf/README.md` lists what each OS gives).

Besides `launch.ready`, each launch reports its milestones as `launch.<name>` in ms since spawn: the main process's own
marks from its log (`entry`, `electron`, `window`, `served`, `bundle`, `logging`, `storage`, `init`, `layers`,
`visible`, `service.starting`, `service.ready`; `src/main/lifecycle/marks.ts`), or each step of the dev command's
output. `launch.painted` and `launch.settled` are when the window's pixels first and last changed, `cpu.work` is the CPU
every process used until ready, and `launch.node.*` is Node's bootstrap timing in builds that accept `--inspect`. The
first launch of each build is discarded, because a new binary pays the antivirus scan. The packaged
returning-user cases keep the GPU shader caches their build compiled in earlier launches, as a person's machine has
them; `first launch` starts each launch without them. `--why always` adds a profiled
launch per build: the main process and the renderer, both from their first statement.
