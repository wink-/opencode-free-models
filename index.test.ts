import { describe, expect, mock, test } from "bun:test"

const definitions: any[] = []
mock.module("@opencode/plugin", () => ({
  Plugin: {
    define(definition: any) {
      definitions.push(definition)
      return definition
    },
  },
}))

const plugin = (await import("./index.ts")).default as any

function makePluginCtx() {
  const hooks: Record<string, any> = {}
  const tools = new Map<string, any>()
  const agents: Record<string, any> = {}
  const ctx: any = {
    options: { models: ["opencode/muse-ember-1.1-free", "opencode/flint-v1.1-free"], refreshIntervalMs: 0, cooldownMs: 1000, log: () => {} },
    model: { async list() { return { data: [] } } },
    agent: {
      async transform(cb: any) {
        cb({
          get: (id: string) => agents[id],
          update: (id: string, fn: any) => {
            if (!agents[id]) agents[id] = { id, name: id, mode: "primary" }
            fn(agents[id])
          },
        })
        return { dispose() {} }
      },
    },
    session: {
      async hook(name: string, cb: any) {
        hooks[name] = cb
        return { dispose() {} }
      },
    },
    event: {
      subscribe(opts: any) {
        return (async function* () {
          while (!opts.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 5))
        })()
      },
    },
    tool: {
      async transform(cb: any) {
        cb({ add(tool: any) { tools.set(tool.name, tool) } })
        return { dispose() {} }
      },
    },
  }
  return { ctx, hooks, tools }
}

describe("plugin telemetry tool wiring", () => {
  test("registers free_models_events and returns real telemetry JSON (including session filter)", async () => {
    const h = makePluginCtx()
    const cleanup = await plugin.setup(h.ctx)
    expect(plugin.id).toBe("opencode.free-models")
    expect(h.tools.has("free_models_events")).toBe(true)
    const tool = h.tools.get("free_models_events")
    // Empty initially.
    let res = await tool.execute({}, { sessionID: "ses_x" })
    expect(JSON.parse(res.content)).toEqual([])
    // Trigger a real rotation through the registered retry hook.
    h.hooks.retry({
      sessionID: "ses_x",
      agent: "free",
      model: { providerID: "opencode", id: "muse-ember-1.1-free" },
      error: { type: "provider.quota" },
      attempt: 1,
      decision: { retry: false },
    })
    res = await tool.execute({}, { sessionID: "ses_x" })
    const events = JSON.parse(res.content)
    expect(events.map((e: any) => e.kind)).toEqual(["rotate-attempt", "rotate-success"])
    expect(events[0]).toMatchObject({ sessionID: "ses_x", from: "muse-ember-1.1-free", reason: "provider.quota" })
    // Filter by session.
    res = await tool.execute({ sessionID: "other" }, {})
    expect(JSON.parse(res.content)).toEqual([])
    await cleanup?.()
  })
})
