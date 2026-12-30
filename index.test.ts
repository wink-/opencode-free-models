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
  const store = new Map<string, unknown>()
  const ctx: any = {
    options: { models: ["opencode/muse-ember-1.1-free", "opencode/flint-v1.1-free"], refreshIntervalMs: 0, cooldownMs: 1000, log: () => {} },
    storage: { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => { store.set(k, v) }, remove: async (k: string) => { store.delete(k) } },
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
  return { ctx, hooks, tools, store }
}

describe("plugin telemetry tool wiring", () => {
  test("free_models_status reports health, groups, routed agents and telemetry counts without session IDs", async () => {
    const h = makePluginCtx()
    h.ctx.options.persistHealth = true
    const cleanup = await plugin.setup(h.ctx)
    const status = h.tools.get("free_models_status")
    h.hooks.retry({
      sessionID: "ses_private",
      agent: "free",
      model: { providerID: "opencode", id: "muse-ember-1.1-free" },
      error: { type: "provider.quota" },
      attempt: 1,
      decision: { retry: false },
    })
    const res = await status.execute({ sessionID: "ses_private" }, {})
    const text: string = res.content
    expect(text).toContain("models=2 healthy=1 cooling=1")
    expect(text).toContain("cooldownRemainingMs=")
    expect(text).toContain("providers opencode=2")
    expect(text).toContain("routeAgents=free agentRegistered=true")
    expect(text).toContain("rotation provider=opencode current=flint-v1.1-free tried=1")
    expect(text).toContain("counts=rotate-attempt:1,rotate-success:1")
    expect(text).not.toContain("ses_private")
    // Durable health is written through the host storage only when enabled, and holds no session IDs.
    await new Promise((r) => setTimeout(r, 5))
    const saved = JSON.stringify(h.store.get("opencode.free-models:health:v1"))
    expect(saved).toContain('"opencode/muse-ember-1.1-free"')
    expect(saved).not.toContain("ses_private")
    await cleanup?.()
  })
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
