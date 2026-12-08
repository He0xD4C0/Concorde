import { describe, expect, test } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { FileMutation } from "@opencode/core/file-mutation"
import { FileWrite } from "@opencode/core/file-write"
import { Flag } from "@opencode/core/flag"
import { Formatter } from "@opencode/core/formatter"
import { InstructionBuiltIns } from "@opencode/core/instructions/builtins"
import { InstructionDiscovery } from "@opencode/core/instruction-discovery"
import { Instructions } from "@opencode/core/instructions/index"
import { Location } from "@opencode/core/location"
import { Mcp } from "@opencode/core/mcp/index"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { ReferenceInstructions } from "@opencode/core/reference/instructions"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionContext } from "@opencode/core/session/context"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { SkillInstructions } from "@opencode/core/skill/instructions"
import { Tool } from "@opencode/core/tool"
import { modelTools } from "@opencode/core/tool/model-policy"
import { EditTool } from "@opencode/core/tool/plugin/edit"
import { PatchTool } from "@opencode/core/tool/plugin/patch"
import { WriteTool } from "@opencode/core/tool/plugin/write"
import { WebSearch } from "@opencode/core/websearch"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect, Layer, Schema } from "effect"
import { testEffect } from "./lib/effect"
import { readInitial } from "./lib/instructions"
import { registerToolPlugin } from "./lib/tool"
import { PluginTestLayer } from "./plugin/fixture"

const makeModel = (
  providerID: string,
  id: string,
  overrides: Partial<Pick<Model.Info, "modelID" | "family" | "canonical">> = {},
): Model.Info => ({
  ...Model.Info.default(Provider.ID.make(providerID), Model.ID.make(id)),
  ...overrides,
  package: Provider.aisdk("@ai-sdk/openai"),
})

const policy = (model: Model.Info | undefined, websearch = true, fullCodeMode = true) => {
  const result = modelTools({ model, websearch, fullCodeMode })
  return { direct: [...result.direct].sort(), hidden: [...result.hidden].sort() }
}

describe("modelTools", () => {
  test("gives GPT-5+ patch and leaves file tools, shell, and websearch in Code Mode when fullCodeMode is on", () => {
    for (const model of [makeModel("openai", "gpt-5"), makeModel("azure", "dep", { modelID: Model.ID.make("gpt-6") })])
      expect(policy(model)).toEqual({
        direct: [],
        hidden: ["edit", "glob", "grep", "webfetch", "write"],
      })
  })

  test("keeps edit and write instead of patch for gpt-4 and gpt-oss models", () => {
    for (const model of [
      makeModel("openai", "gpt-4.1"),
      makeModel("openrouter", "openai/gpt-oss-120b"),
      makeModel("azure", "gpt-dep", { modelID: Model.ID.make("gpt-4o") }),
    ])
      expect(policy(model)).toEqual({
        direct: [],
        hidden: ["glob", "grep", "patch", "webfetch"],
      })
  })

  test("leaves built-ins in Code Mode for all models when fullCodeMode is on", () => {
    for (const model of [
      makeModel("anthropic", "custom-sonnet"),
      makeModel("claude-agent", "opus"),
      makeModel("deepseek", "deepseek-reasoner"),
      makeModel("zhipu", "glm-5.3"),
      makeModel("google", "gemini-4-neon"),
    ])
      expect(policy(model)).toEqual({
        direct: [],
        hidden: ["glob", "grep", "patch", "webfetch"],
      })
  })

  test("applies patch and websearch rules when fullCodeMode is off", () => {
    expect(policy(makeModel("openai", "gpt-5"), true, false)).toEqual({ direct: [], hidden: ["edit", "write"] })
    expect(policy(makeModel("claude-agent", "opus"), false, false)).toEqual({
      direct: [],
      hidden: ["patch", "websearch"],
    })
  })

  test("handles absent models when fullCodeMode is on, hiding websearch when unavailable", () => {
    expect(policy(undefined, true, true)).toEqual({
      direct: [],
      hidden: ["glob", "grep", "webfetch"],
    })
    expect(policy(undefined, false, true)).toEqual({
      direct: [],
      hidden: ["glob", "grep", "webfetch", "websearch"],
    })
  })
})

const emptyInstructions = () => Effect.succeed(Instructions.empty)
const makeContextLayer = (overrides: string | undefined) =>
  Layer.mergeAll(
    PluginTestLayer,
    AppNodeBuilder.build(LayerNode.group([SessionContext.node, FileMutation.node, FileWrite.node, Formatter.node]), [
      Location.node.replace(Location.boundNode({ directory: AbsolutePath.make("/project") })),
      Mcp.node.replace(
        Layer.mock(Mcp.Service, {
          awaitStartup: () => Effect.void,
          instructions: () => Effect.succeed([{ server: Mcp.ServerName.make("alpha"), instructions: "Alpha docs" }]),
          tools: () =>
            Effect.succeed([{
              server: Mcp.ServerName.make("alpha"), name: "search", inputSchema: { type: "object" }, grant: "primary-search",
            }]),
        }),
      ),
      InstructionBuiltIns.node.replace(Layer.mock(InstructionBuiltIns.Service, { load: emptyInstructions })),
      InstructionDiscovery.node.replace(
        Layer.mock(InstructionDiscovery.Service, {
          project: true,
          global: true,
          claude: true,
          load: emptyInstructions,
        }),
      ),
      SkillInstructions.node.replace(Layer.mock(SkillInstructions.Service, { load: emptyInstructions })),
      ReferenceInstructions.node.replace(Layer.mock(ReferenceInstructions.Service, { load: emptyInstructions })),
    ]),
  ).pipe(Layer.provide(Layer.succeed(Flag.Overrides, overrides)))

const setupContext = Effect.gen(function* () {
  const agents = yield* Agent.Service
  const providers = yield* Provider.Service
  const models = yield* Model.Service
  const registry = yield* Tool.Service
  const websearch = yield* WebSearch.Service
  const sessions = yield* Session.Service
  const context = yield* SessionContext.Service
  const flags = yield* Flag.Service
  const fullCodeMode = yield* flags.enabled("full_codemode")

  yield* Effect.all([
    registerToolPlugin(EditTool.Plugin),
    registerToolPlugin(WriteTool.Plugin),
    registerToolPlugin(PatchTool.Plugin),
  ])
  yield* agents.transform((editor) =>
    editor.update(Agent.defaultID, (agent) => {
      agent.mode = "primary"
    }),
  )
  yield* providers.transform((editor) => {
    for (const id of ["openai", "anthropic", "deepseek"])
      editor.update(Provider.ID.make(id), (provider) => {
        provider.activation = "enabled"
      })
  })
  yield* models.transform((editor) => {
    for (const [provider, id] of [
      ["openai", "gpt-5"],
      ["anthropic", "claude-sonnet-4-5"],
      ["deepseek", "deepseek-reasoner"],
    ] as const)
      editor.update(Provider.ID.make(provider), Model.ID.make(id), (model) => {
        model.package = Provider.aisdk("@ai-sdk/openai")
      })
  })
  yield* websearch.transform((editor) =>
    editor.add({ id: WebSearch.ID.make("exa"), name: "Exa", execute: () => Effect.succeed([]) }),
  )
  yield* registry.transform((editor) => {
    for (const name of ["read", "glob", "grep", "webfetch", "websearch", "shell"]) {
      const variant = name === "read" || name === "shell"
      editor.add({
        name,
        description: `Direct ${name}`,
        input: Schema.Struct({}),
        output: Schema.String,
        options: variant
          ? fullCodeMode
            ? { codemode: { pinned: true, description: `Code Mode ${name}` } }
            : { codemode: false }
          : name === "websearch"
            ? { codemode: fullCodeMode }
            : { codemode: false },
        execute: () => Effect.succeed({ output: name }),
      })
    }
    editor.add({
      name: "session_move",
      description: "Move session",
      input: Schema.Struct({}),
      output: Schema.String,
      options: { namespace: "opencode", codemode: { pinned: true } },
      execute: () => Effect.succeed({ output: "moved" }),
    })
  })

  const select = (providerID: string, id: string, role: "primary" | "executor" = "primary") =>
    Effect.gen(function* () {
      const parent = yield* sessions.create({
        location: Location.Ref.make({ directory: AbsolutePath.make("/project") }),
        model: Model.Ref.make({ providerID: Provider.ID.make(providerID), id: Model.ID.make(id) }),
      })
      const session = role === "primary" ? parent : yield* sessions.create({ parentID: parent.id })
      return yield* context.select(session.id)
    })

  return { websearch, context, select }
})

const names = (selected: SessionContext.Selection) => selected.tools.definitions.map((tool) => tool.name)
const defaultIt = testEffect(makeContextLayer(undefined))
const codeModeIt = testEffect(makeContextLayer("full_codemode"))

describe("SessionContext.select model tool policy", () => {
  defaultIt.effect("offers only the primary's tools and granted MCP tools", () =>
    Effect.gen(function* () {
      const { select } = yield* setupContext
      expect(names(yield* select("openai", "gpt-5"))).toEqual(["alpha_search", "glob", "grep", "read", "websearch"])
    }),
  )

  codeModeIt.effect("keeps role boundaries with Code Mode flags and chooses each executor model's edit tools", () =>
    Effect.gen(function* () {
      const { websearch, context, select } = yield* setupContext
      const primary = yield* select("openai", "gpt-5")
      expect(names(primary)).toEqual(["alpha_search", "glob", "grep", "read", "websearch"])
      expect(primary.tools.codeModeCatalog).toBeUndefined()
      expect((yield* readInitial(primary.instructions)).text).toContain("Alpha docs")

      const gpt = yield* select("openai", "gpt-5", "executor")
      expect(names(gpt)).toEqual(["glob", "grep", "patch", "read", "shell"])
      expect(gpt.tools.codeModeCatalog).toBeUndefined()
      const claude = yield* select("anthropic", "claude-sonnet-4-5", "executor")
      expect(names(claude)).toEqual(["edit", "glob", "grep", "read", "shell", "write"])

      yield* websearch.select(false)
      expect(names(yield* select("openai", "gpt-5"))).not.toContain("websearch")

      const unavailable = yield* select("openai", "gpt-5-missing", "executor")
      expect(names(unavailable)).toContain("patch")
      expect(yield* context.load(unavailable).pipe(Effect.flip)).toBeInstanceOf(SessionRunnerModel.ModelUnavailableError)
    }),
  )
})
