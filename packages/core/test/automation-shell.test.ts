import { expect } from "bun:test"
import { Automation } from "@opencode/core/automation"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Instance } from "@opencode/core/instance/service"
import { PersistentPty } from "@opencode/core/persistent-pty"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { AbsolutePath } from "@opencode/schema/schema"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { offlineModels } from "./fixture/models"
import { disabledPersistentPtyLayer } from "./fixture/persistent-pty"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { Effect, Layer } from "effect"

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Automation.node, Bus.node, Database.node, Instance.node, Session.node]), [
    offlineModels,
    PersistentPty.node.replace(disabledPersistentPtyLayer),
    SessionExecution.node.replace(
      Layer.mock(SessionExecution.Service, { wake: () => Effect.die("Shell actions must not wake a session") }),
    ),
  ]),
)

it.live("rejects new unattended shell and code automations", () =>
  Effect.gen(function* () {
    const directory = AbsolutePath.make((yield* tmpdirScoped()).path)
    const session = yield* (yield* Session.Service).create({ location: { directory } })
    const automations = yield* Automation.Service
    for (const action of [
      { type: "shell", command: "echo legacy" },
      { type: "code", code: "return" },
    ] as const) {
      const request = { name: "legacy", sessionID: session.id, trigger: { type: "every", every: "1 hour" }, action }
      const error = yield* Effect.flip(automations.create(request as unknown as Automation.CreateInput))
      expect(error).toMatchObject({ reason: "Only prompt automations can be created" })
    }
    expect(yield* automations.list()).toEqual([])
  }),
)
