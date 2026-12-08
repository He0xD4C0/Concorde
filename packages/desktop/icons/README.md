# Concorde 桌面图标

Electron 开发入口与各个发行渠道共用 [concorde/](concorde/) 下的图标。打包时 Electron Builder 读取这里的源文件。

| 文件 | 用途 |
| --- | --- |
| `icon.ico` | Windows 窗口、可执行文件和 NSIS 安装器 |
| `icon.png` | 桌面窗口和 Linux 打包图标 |
| `icon.icns` | macOS 应用包 |
| `dock.png` | macOS Dock 图标 |

更新图标时，在 `concorde/` 中维护各平台源文件。Windows ICO 含多种尺寸；检查小尺寸的轮廓，macOS 同时检查应用图标与 Dock 图标的留白。
