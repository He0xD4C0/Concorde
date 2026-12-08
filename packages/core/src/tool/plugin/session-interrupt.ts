export * as SessionInterruptTool from "./session-interrupt.js"

import type { Context } from "@opencode/plugin/effect/plugin"
import { Effect, Schema } from "effect"
import { directChild } from "./session-search.js"
import { Job } from "../../job.js"
import { Session } from "../../session.js"
import { toolFailure } from "../runtime.js"

export const Input = Schema.Struct({
  sessionID: Session.ID.annotate({ description: "The session to interrupt." }),
})

export const Plugin = {
  id: "opencode.tool.session-interrupt",
  effect: Effect.fn("SessionInterruptTool.Plugin")(function* (ctx: Context) {
    const sessions = yield* Session.Service
    const jobs = yield* Job.Service

    // Cancelled jobs send no completion notice, so nothing wakes these sessions again. They're cancelled before the
    // interrupt, so none finishes in between, and after it, for any the last step started.
    const stop = (sessionID: Session.ID): Effect.Effect<void> =>
      Effect.gen(function* () {
        yield* jobs.cancelSession(sessionID)
        yield* sessions.interrupt(sessionID)
        yield* jobs.cancelSession(sessionID)
      })

    yield* ctx.tool
      .transform((editor) => {
        editor.add({
          name: "interrupt",
          description: "Stop one of your direct executors and cancel its background work.",
          input: Input,
          output: Schema.String,
          options: { namespace: "opencode.session", codemode: false },
          execute: (input, context) =>
            Effect.gen(function* () {
              yield* directChild(sessions, context.sessionID, input.sessionID)
              yield* stop(input.sessionID)
              return { output: `Interrupted session ${input.sessionID}.` }
            }).pipe(Effect.mapError(toolFailure(`Unable to interrupt session ${input.sessionID}`))),
        })
      })
      .pipe(Effect.orDie)
  }),
}
