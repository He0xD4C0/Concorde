import { expect, test } from "bun:test"
import { isCollidingDevShortcut, resolveIdentity } from "./identity"

test.each([
  {
    channel: "dev",
    packaged: true,
    appName: "Concorde Dev",
    appID: "app.concorde.desktop.dev",
    appUserModelID: "app.concorde.desktop.dev",
  },
  {
    channel: "beta",
    packaged: true,
    appName: "Concorde Beta",
    appID: "app.concorde.desktop.beta",
    appUserModelID: "app.concorde.desktop.beta",
  },
  {
    channel: "prod",
    packaged: true,
    appName: "Concorde",
    appID: "app.concorde.desktop",
    appUserModelID: "app.concorde.desktop",
  },
  {
    channel: "local",
    packaged: false,
    appName: "Concorde Dev",
    appID: "app.concorde.desktop.dev",
    appUserModelID: "app.concorde.desktop.local",
  },
  {
    channel: "dev",
    packaged: false,
    appName: "Concorde Dev",
    appID: "app.concorde.desktop.dev",
    appUserModelID: "app.concorde.desktop.local",
  },
] as const)(
  "identity for $channel (packaged=$packaged) isolates unpackaged AUMID from installed channels",
  ({ channel, packaged, appName, appID, appUserModelID }) => {
    expect(resolveIdentity(channel, packaged)).toEqual({ appName, appID, appUserModelID })
  },
)

const installedExe = "C:\\Users\\user\\AppData\\Local\\Programs\\app.concorde.desktop.dev\\Concorde Dev.exe"

const devElectron = "D:\\repo\\node_modules\\electron\\dist\\electron.exe"

test.each([
  {
    name: "unpackaged Electron.lnk claiming the installed dev AUMID",
    shortcut: { appUserModelId: "app.concorde.desktop.dev", target: devElectron },
    expected: true,
  },
  {
    name: "case-insensitive AUMID match",
    shortcut: { appUserModelId: "APP.Concorde.Desktop.Dev", target: devElectron },
    expected: true,
  },
  {
    name: "unpackaged Electron.lnk with the isolated local AUMID",
    shortcut: { appUserModelId: "app.concorde.desktop.local", target: devElectron },
    expected: false,
  },
  {
    name: "unrelated app shortcut",
    shortcut: { appUserModelId: "com.example.other", target: devElectron },
    expected: false,
  },
  {
    name: "shortcut without an AUMID",
    shortcut: { target: devElectron },
    expected: false,
  },
  {
    name: "shortcut targeting the installed executable itself",
    shortcut: { appUserModelId: "app.concorde.desktop.dev", target: installedExe.toLowerCase() },
    expected: false,
  },
])("isCollidingDevShortcut returns $expected for $name", ({ shortcut, expected }) => {
  expect(isCollidingDevShortcut(shortcut, "app.concorde.desktop.dev", installedExe)).toBe(expected)
})
