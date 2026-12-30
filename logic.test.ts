import { describe, expect, test } from "bun:test"
import { MalformedCatalogError, RingBuffer, TELEMETRY_CAPACITY, createFreeRotator, discoverFreeModels, formatRefreshResult, formatStatus, isRotateError, normalizeOptions, sanitizeReason, summarizeTelemetry } from "./logic.ts"

const freeModels = [
  { providerID: "opencode", id: "muse-ember-1.1-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
  { providerID: "opencode", id: "flint-v1.1-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
  { providerID: "opencode", id: "hy4-flash-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
  { providerID: "opencode", id: "paid", enabled: true, capabilities: { tools: true }, cost: [{ input: 1, output: 2 }] },
  { providerID: "opencode", id: "disabled-free", enabled: false, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
  { providerID: "opencode", id: "notext-free", enabled: true, capabilities: { tools: false }, cost: [{ input: 0, output: 0 }] },
  { providerID: "google-ai-plan", id: "gemini-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
  { providerID: "opencode-go", id: "go-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
]

function makeCtx(models = freeModels) {
  const hooks: Record<string, any> = {}
  const disposals: string[] = []
  const agents: Record<string, any> = {}
  const agentTransforms: Array<(editor: any) => void> = []
  let reloads = 0
  let subscribed: any = null
  let aborted = false
  const eventQueue: any[] = []
  let wake: (() => void) | undefined
  const ctx: any = {
    model: { async list(input: any) { return { data: models } } },
    agent: {
      async transform(cb: any) {
        agentTransforms.push(cb)
        cb({ get: (id: string) => agents[id], update: (id: string, fn: any) => { if (!agents[id]) agents[id] = { id, name: id, mode: "primary" }; fn(agents[id]) } })
        return { dispose() { disposals.push("agent") } }
      },
      async reload() { reloads += 1 },
    },
    session: {
      async hook(name: string, cb: any) {
        hooks[name] = cb
        return { dispose() { disposals.push(name) } }
      },
    },
    event: {
      subscribe(opts: any) {
        subscribed = opts
        return (async function* () {
          while (!opts.signal.aborted) {
            const ev = eventQueue.shift()
            if (ev) { yield ev; continue }
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, 5)
              wake = () => { clearTimeout(timer); resolve() }
            })
          }
        })()
      },
    },
  }
  function push(ev: any) { eventQueue.push(ev); wake?.(); wake = undefined }
  /** Re-run the agent transform the way the host does when agents are recomputed: a fresh (non-cumulative) editor over user-defined agents only. */
  function rerunAgentTransform(base: Record<string, any> = {}) {
    const out: Record<string, any> = { ...base }
    for (const cb of agentTransforms) cb({ get: (id: string) => out[id], update: (id: string, fn: any) => { if (!out[id]) out[id] = { id, name: id, mode: "primary" }; fn(out[id]) } })
    return out
  }
  return { ctx, hooks, agents, agentTransforms, disposals, push, rerunAgentTransform, getReloads: () => reloads, getSubscribed: () => subscribed, isAborted: () => aborted }
}

describe("discoverFreeModels", () => {
  test("keeps only enabled, tool-capable, zero-input-cost opencode/opencode-go models", () => {
    const list = discoverFreeModels(freeModels as any)
    expect(list.map((m) => `${m.providerID}/${m.id}`)).toEqual([
      "opencode/muse-ember-1.1-free",
      "opencode/flint-v1.1-free",
      "opencode/hy4-flash-free",
      "opencode-go/go-free",
    ])
    expect(discoverFreeModels(null)).toEqual([])
    expect(discoverFreeModels([{ providerID: "opencode", id: "x", enabled: true, capabilities: { tools: true }, cost: [] }] as any)).toEqual([])
  })
})

describe("normalizeOptions", () => {
  test("uses discovered models and strong+transient error defaults", () => {
    const c = normalizeOptions({}, discoverFreeModels(freeModels as any))
    expect(c.agent).toBe("free")
    expect(c.byProvider.get("opencode")).toEqual(["muse-ember-1.1-free", "flint-v1.1-free", "hy4-flash-free"])
    expect(c.errors.has("provider.quota")).toBe(true)
    expect(c.errors.has("provider.rate-limit")).toBe(true)
    expect(c.errors.has("provider.invalid-request")).toBe(false)
    expect(c.retryDelayMs).toBe(100)
  })
  test("explicit models override discovery, grouped by provider, duplicates rejected", () => {
    const c = normalizeOptions({ models: ["opencode/a-free", "opencode/b-free", "opencode-go/c-free"], errors: ["provider.quota"], retryDelayMs: 0, agent: "my-free" }, [])
    expect(c.agent).toBe("my-free")
    expect(c.byProvider.get("opencode")).toEqual(["a-free", "b-free"])
    expect(c.byProvider.get("opencode-go")).toEqual(["c-free"])
    expect(c.errors.has("provider.rate-limit")).toBe(false)
    expect(c.retryDelayMs).toBe(0)
    expect(() => normalizeOptions({ models: ["opencode/a", "opencode/a"] })).toThrow(/duplicate model/)
    expect(() => normalizeOptions({ models: ["bad"] })).toThrow(/invalid model reference/)
    expect(() => normalizeOptions({ errors: [] })).toThrow(/non-empty/)
    expect(() => normalizeOptions({ agent: "" })).toThrow(/agent/)
    expect(() => normalizeOptions({ extraAgents: "free-worker" })).toThrow(/extraAgents/)
    expect(() => normalizeOptions({ extraAgents: ["ok", "bad agent"] })).toThrow(/extraAgents/)
    const extra = normalizeOptions({ extraAgents: ["free-worker", "free", "free-worker"] }, [])
    expect(extra.routeAgents).toEqual(["free", "free-worker"])
    expect(() => normalizeOptions({ retryDelayMs: -1 })).toThrow(/retryDelayMs/)
    expect(() => normalizeOptions({ bogus: true })).toThrow(/unknown option/)
  })
})

describe("rotator hooks and agent", () => {
  test("registers free agent with first free model and installs resolve/retry hooks; cleanup disposes", async () => {
    const f = makeCtx()
    const rot = createFreeRotator(f.ctx, {}, discoverFreeModels(freeModels as any))
    expect(rot.config.byProvider.get("opencode")?.length).toBe(3)
    const cleanup = await rot.setup()
    expect(f.agents.free).toBeTruthy()
    expect(f.agents.free.mode).toBe("all")
    expect(f.agents.free.model).toEqual({ providerID: "opencode", id: "muse-ember-1.1-free" })
    expect(f.agents.free.description).toContain("rotates across free OpenCode models")
    expect(typeof f.hooks["experimental.model.resolve"]).toBe("function")
    expect(typeof f.hooks["retry"]).toBe("function")
    await new Promise((r) => setTimeout(r, 10))
    expect(f.getSubscribed()?.types).toContain("session.execution.succeeded")
    await cleanup()
    expect(f.disposals.sort()).toEqual(["agent", "experimental.model.resolve", "retry"])
  })
  test("does not overwrite an existing free agent", async () => {
    const f = makeCtx()
    f.agents.free = { id: "free", name: "Mine", mode: "primary", model: { providerID: "opencode", id: "custom" } }
    const rot = createFreeRotator(f.ctx, {}, discoverFreeModels(freeModels as any))
    await rot.setup()
    expect(f.agents.free.name).toBe("Mine")
    expect(f.agents.free.model).toEqual({ providerID: "opencode", id: "custom" })
  })
  test("model.resolve routes only free-agent primary requests within the selected provider group", async () => {
    const f = makeCtx()
    const rot = createFreeRotator(f.ctx, {}, discoverFreeModels(freeModels as any))
    await rot.setup()
    const ev = { sessionID: "ses_1", agent: "free", kind: "primary", model: { providerID: "opencode", id: "foo" } }
    rot.resolveModel(ev)
    expect(ev.model).toEqual({ providerID: "opencode", id: "muse-ember-1.1-free" })
    const ev2 = { sessionID: "ses_1", agent: "build", kind: "primary", model: { providerID: "opencode", id: "foo" } }
    rot.resolveModel(ev2)
    expect(ev2.model).toEqual({ providerID: "opencode", id: "foo" })
    const ev3 = { sessionID: "ses_2", agent: "free", kind: "primary", model: { providerID: "google-ai-plan", id: "x" } }
    rot.resolveModel(ev3)
    expect(ev3.model).toEqual({ providerID: "google-ai-plan", id: "x" })
    const ev4 = { sessionID: "ses_3", agent: "free", kind: "primary", model: { providerID: "opencode", id: "flint-v1.1-free" } }
    rot.resolveModel(ev4)
    expect(ev4.model).toEqual({ providerID: "opencode", id: "flint-v1.1-free" })
  })
  test("retry rotates through every free model on quota/free-limit/rate-limit and stops when exhausted", async () => {
    const f = makeCtx()
    const logs: string[] = []
    const rot = createFreeRotator(f.ctx, { log: (m: string) => logs.push(m) }, discoverFreeModels(freeModels as any))
    await rot.setup()
    const current = (sessionID = "ses_1") => {
      const ev = { sessionID, agent: "free", kind: "primary", model: { providerID: "opencode", id: "" } }
      rot.resolveModel(ev)
      return ev.model!.id
    }
    expect(current()).toBe("muse-ember-1.1-free")
    // first failure -> flint
    let ev: any = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota", status: 429 }, attempt: 1, decision: { retry: false } }
    rot.retry(ev)
    expect(ev.decision).toEqual({ retry: true, delay: 100 })
    expect(current()).toBe("flint-v1.1-free")
    // second failure -> hy4
    ev = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "flint-v1.1-free" }, error: { type: "provider.rate-limit", status: 429 }, attempt: 2, decision: { retry: false } }
    rot.retry(ev)
    expect(ev.decision.retry).toBe(true)
    expect(current()).toBe("hy4-flash-free")
    // third failure -> all tried
    ev = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "hy4-flash-free" }, error: { type: "provider.free-limit" }, attempt: 3, decision: { retry: true, delay: 100 } }
    rot.retry(ev)
    expect(ev.decision).toEqual({ retry: false })
    expect(logs.join("\n")).toContain("exhausted agent=free tried=3 reason=provider.free-limit")
    expect(logs.join("\n")).not.toContain("ses_1")
  })
  test("extraAgents share the free rotation and logs name the calling agent", async () => {
    const f = makeCtx()
    const logs: string[] = []
    const rot = createFreeRotator(f.ctx, { extraAgents: ["free-worker"], log: (m: string) => logs.push(m) }, discoverFreeModels(freeModels as any))
    const ev: any = { sessionID: "ses_fw", agent: "free-worker", kind: "primary", model: { providerID: "opencode", id: "x" } }
    rot.resolveModel(ev)
    expect(ev.model).toEqual({ providerID: "opencode", id: "muse-ember-1.1-free" })
    const other: any = { sessionID: "ses_o", agent: "other", kind: "primary", model: { providerID: "opencode", id: "x" } }
    rot.resolveModel(other)
    expect(other.model).toEqual({ providerID: "opencode", id: "x" })
    const r: any = { sessionID: "ses_fw", agent: "free-worker", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota" }, decision: { retry: false } }
    rot.retry(r)
    expect(r.decision).toEqual({ retry: true, delay: 100 })
    expect(logs.join("\n")).toContain("rotating agent=free-worker muse-ember-1.1-free -> flint-v1.1-free")
    expect(rot.getStatus("ses_fw").rotation).toMatchObject({ currentId: "flint-v1.1-free" })
    const primary: any = { sessionID: "ses_p", agent: "free", kind: "primary", model: { providerID: "opencode", id: "x" } }
    rot.resolveModel(primary)
    expect(primary.model).toEqual({ providerID: "opencode", id: "flint-v1.1-free" })
  })
  test("ignores non-trigger errors, other agents, and providers without free models", async () => {
    const f = makeCtx()
    const rot = createFreeRotator(f.ctx, {}, discoverFreeModels(freeModels as any))
    await rot.setup()
    const ev: any = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.invalid-request", status: 400 }, attempt: 1, decision: { retry: false } }
    rot.retry(ev)
    expect(ev.decision).toEqual({ retry: false })
    const ev2: any = { sessionID: "ses_1", agent: "other", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota" }, attempt: 1, decision: { retry: false } }
    rot.retry(ev2)
    expect(ev2.decision).toEqual({ retry: false })
    const ev3: any = { sessionID: "ses_1", agent: "free", model: { providerID: "google-ai-plan", id: "gemini-free" }, error: { type: "provider.quota" }, attempt: 1, decision: { retry: false } }
    rot.retry(ev3)
    expect(ev3.decision).toEqual({ retry: false })
  })
  test("event resets: success clears tried but keeps the working model; new input clears tried; model.selected resets selection", async () => {
    const f = makeCtx()
    const rot = createFreeRotator(f.ctx, {}, discoverFreeModels(freeModels as any))
    await rot.setup()
    const resolve = (sid = "ses_1", id = "") => {
      const ev = { sessionID: sid, agent: "free", kind: "primary", model: { providerID: "opencode", id } }
      rot.resolveModel(ev)
      return ev.model!.id
    }
    expect(resolve()).toBe("muse-ember-1.1-free")
    let r: any = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota" }, attempt: 1, decision: { retry: false } }
    rot.retry(r)
    expect(resolve()).toBe("flint-v1.1-free")
    // success clears tried, keeps flint
    f.push({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } })
    await new Promise((r) => setTimeout(r, 20))
    expect(resolve()).toBe("flint-v1.1-free")
    // new input clears tried; starts at flint again
    f.push({ type: "session.inbox.delivered", data: { sessionID: "ses_1" } })
    await new Promise((r) => setTimeout(r, 20))
    expect(resolve()).toBe("flint-v1.1-free")
    // model.selected resets state; selected free model becomes start
    f.push({ type: "session.model.selected", data: { sessionID: "ses_1" } })
    await new Promise((r) => setTimeout(r, 20))
    expect(resolve("ses_1", "hy4-flash-free")).toBe("hy4-flash-free")
  })
  test("retryDelayMs 0 and per-provider grouping", async () => {
    const f = makeCtx()
    const rot = createFreeRotator(f.ctx, { models: ["opencode/a-free", "opencode/b-free", "opencode-go/x-free", "opencode-go/y-free"], retryDelayMs: 0 }, [])
    await rot.setup()
    const ev: any = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode-go", id: "x-free" }, error: { type: "provider.quota" }, attempt: 1, decision: { retry: false } }
    rot.retry(ev)
    expect(ev.decision).toEqual({ retry: true, delay: 0 })
    const resolveEv = { sessionID: "ses_1", agent: "free", kind: "primary", model: { providerID: "opencode-go", id: "x-free" } }
    rot.resolveModel(resolveEv)
    expect(resolveEv.model).toEqual({ providerID: "opencode-go", id: "y-free" })
  })
})

describe("isRotateError", () => {
  test("matches configured types only", () => {
    const errors = normalizeOptions({}, []).errors
    expect(isRotateError({ type: "provider.quota" }, errors)).toBe(true)
    expect(isRotateError({ type: "provider.rate-limit" }, errors)).toBe(true)
    expect(isRotateError({ type: "provider.content-filter" }, errors)).toBe(false)
    expect(isRotateError(undefined, errors)).toBe(false)
  })
})


describe("free-scout: options, cooldowns, refresh and status", () => {
  test("normalizeOptions validates cooldownMs/refreshIntervalMs and records explicit models", () => {
    const c = normalizeOptions({ cooldownMs: 5000, refreshIntervalMs: 0, models: ["opencode/a-free"] })
    expect(c.cooldownMs).toBe(5000)
    expect(c.refreshIntervalMs).toBe(0)
    expect(c.explicitModels).toBe(true)
    const auto = normalizeOptions({}, discoverFreeModels(freeModels as any))
    expect(auto.cooldownMs).toBe(300000)
    expect(auto.refreshIntervalMs).toBe(300000)
    expect(auto.explicitModels).toBe(false)
    expect(() => normalizeOptions({ cooldownMs: -1 })).toThrow(/cooldownMs/)
    expect(() => normalizeOptions({ refreshIntervalMs: NaN })).toThrow(/refreshIntervalMs/)
    expect(() => normalizeOptions({ refreshIntervalMs: "5" })).toThrow(/refreshIntervalMs/)
  })

  test("a failed model cools down, new sessions skip it, and it returns after cooldown", () => {
    const f = makeCtx()
    let clock = 1000
    const rot = createFreeRotator(f.ctx, { cooldownMs: 1000, refreshIntervalMs: 0 }, discoverFreeModels(freeModels as any), { now: () => clock })
    const ev1 = { sessionID: "ses_1", agent: "free", kind: "primary", model: { providerID: "opencode", id: "" } }
    rot.resolveModel(ev1)
    expect(ev1.model!.id).toBe("muse-ember-1.1-free")
    const r1: any = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota" }, decision: { retry: false } }
    rot.retry(r1)
    expect(r1.decision.retry).toBe(true)
    let status = rot.getStatus("ses_1")
    expect(status.cooling).toBe(1)
    expect(status.models.find((m) => m.id === "muse-ember-1.1-free")).toMatchObject({ cooling: true, failures: 1, consecutiveFailures: 1, lastError: "provider.quota" })
    // New session starts at the next healthy model, skipping the cooling one.
    const ev2 = { sessionID: "ses_2", agent: "free", kind: "primary", model: { providerID: "opencode", id: "" } }
    rot.resolveModel(ev2)
    expect(ev2.model!.id).toBe("flint-v1.1-free")
    clock = 1500
    status = rot.getStatus()
    expect(status.cooling).toBe(1)
    clock = 2001
    status = rot.getStatus()
    expect(status.cooling).toBe(0)
    const ev3 = { sessionID: "ses_3", agent: "free", kind: "primary", model: { providerID: "opencode", id: "" } }
    rot.resolveModel(ev3)
    expect(ev3.model!.id).toBe("muse-ember-1.1-free")
  })

  test("retry prefers healthy untried models, but still falls back to cooled ones when all remaining are cooling", () => {
    const f = makeCtx()
    let clock = 100
    const rot = createFreeRotator(f.ctx, { cooldownMs: 5000, refreshIntervalMs: 0 }, discoverFreeModels(freeModels as any), { now: () => clock })
    const ev = { sessionID: "ses_1", agent: "free", kind: "primary", model: { providerID: "opencode", id: "" } }
    rot.resolveModel(ev)
    expect(ev.model!.id).toBe("muse-ember-1.1-free")
    // Mark flint cooling externally by failing it in another session first.
    const other = { sessionID: "ses_other", agent: "free", kind: "primary", model: { providerID: "opencode", id: "flint-v1.1-free" } }
    rot.resolveModel(other)
    expect(other.model!.id).toBe("flint-v1.1-free")
    rot.retry({ sessionID: "ses_other", agent: "free", model: { providerID: "opencode", id: "flint-v1.1-free" }, error: { type: "provider.rate-limit" }, decision: { retry: false } })
    // ses_1 fails muse: flint is cooling, so it jumps to hy4 (healthy).
    const r: any = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota" }, decision: { retry: false } }
    rot.retry(r)
    expect(rot.getStatus("ses_1").rotation).toMatchObject({ currentId: "hy4-flash-free" })
    // Now hy4 also fails: the only untried id is flint (cooling); fallback tries it rather than stopping early.
    const r2: any = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "hy4-flash-free" }, error: { type: "provider.quota" }, decision: { retry: false } }
    rot.retry(r2)
    expect(rot.getStatus("ses_1").rotation).toMatchObject({ currentId: "flint-v1.1-free", tried: 2 })
    // flint fails too -> all three tried, exhausted; flint cooling from both failures.
    const r3: any = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "flint-v1.1-free" }, error: { type: "provider.quota" }, decision: { retry: true } }
    rot.retry(r3)
    expect(r3.decision).toEqual({ retry: false })
    expect(rot.getStatus().models.find((m) => m.id === "flint-v1.1-free")?.failures).toBe(2)
  })

  test("success events clear tried state and count a success for the working model", async () => {
    const f = makeCtx()
    let clock = 1000
    const rot = createFreeRotator(f.ctx, { cooldownMs: 5000, refreshIntervalMs: 0 }, discoverFreeModels(freeModels as any), { now: () => clock })
    await rot.setup()
    const r: any = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota" }, decision: { retry: false } }
    rot.retry(r)
    expect(rot.getStatus("ses_1").rotation).toMatchObject({ currentId: "flint-v1.1-free", tried: 1 })
    f.push({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } })
    await new Promise((res) => setTimeout(res, 20))
    const status = rot.getStatus("ses_1")
    expect(status.rotation).toMatchObject({ currentId: "flint-v1.1-free", tried: 0 })
    const flint = status.models.find((m) => m.id === "flint-v1.1-free")
    expect(flint).toMatchObject({ successes: 1, consecutiveFailures: 0, cooling: false })
    expect(flint?.lastSuccessAt).toBe(1000)
    // A success on flint clears failures if flint had failed previously. (Muse remains cooling.)
    expect(status.models.find((m) => m.id === "muse-ember-1.1-free")?.cooling).toBe(true)
  })

  test("refreshNow updates discovery, adjusts rotations, and reports additions/removals", async () => {
    const f = makeCtx()
    let catalog = [
      { providerID: "opencode", id: "muse-ember-1.1-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
      { providerID: "opencode", id: "flint-v1.1-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
    ]
    let clock = 500
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 0 }, discoverFreeModels(catalog as any), {
      now: () => clock,
      refreshCatalog: async () => discoverFreeModels(catalog as any),
    })
    const ev = { sessionID: "ses_1", agent: "free", kind: "primary", model: { providerID: "opencode", id: "" } }
    rot.resolveModel(ev)
    expect(ev.model!.id).toBe("muse-ember-1.1-free")
    catalog = [
      { providerID: "opencode", id: "deepseek-v4.1-flash-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
      { providerID: "opencode", id: "flint-v1.1-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
      { providerID: "opencode", id: "hy4-flash-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
    ]
    const res = await rot.refreshNow()
    expect(res.ok).toBe(true)
    expect(res.added.sort()).toEqual(["opencode/deepseek-v4.1-flash-free", "opencode/hy4-flash-free"])
    expect(res.removed).toEqual(["opencode/muse-ember-1.1-free"])
    expect(res.total).toBe(3)
    expect(rot.getStatus().lastRefreshAt).toBe(500)
    // The old session pointed at the removed model; it is moved to the first healthy remaining model.
    expect(rot.getStatus("ses_1").rotation).toMatchObject({ currentId: "deepseek-v4.1-flash-free" })
    const ev2 = { sessionID: "ses_2", agent: "free", kind: "primary", model: { providerID: "opencode", id: "" } }
    rot.resolveModel(ev2)
    expect(ev2.model!.id).toBe("deepseek-v4.1-flash-free")
    // Refresh failure keeps the previous list and records only a reason code.
    const rot2 = createFreeRotator(f.ctx, { refreshIntervalMs: 0, log: () => {} }, discoverFreeModels(catalog as any), { refreshCatalog: async () => { throw new Error("secret-ish message") } })
    const failed = await rot2.refreshNow()
    expect(failed).toMatchObject({ ok: false, reason: "catalog_error", total: 3 })
    expect(rot2.getStatus().lastRefreshError).toBe("catalog_error")
    expect(rot2.getStatus().total).toBe(3)
  })

  test("empty or non-array catalog refresh keeps the previous models and fails closed", async () => {
    const f = makeCtx()
    const initial = discoverFreeModels(freeModels as any)
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 0, log: () => {} }, initial, { refreshCatalog: async () => [] })
    const res = await rot.refreshNow()
    expect(res).toMatchObject({ ok: false, reason: "empty_catalog", total: 4, added: [], removed: [] })
    expect(rot.getStatus()).toMatchObject({ total: 4, lastRefreshError: "empty_catalog" })
    expect(rot.config.models.map((m) => m.id)).toEqual(initial.map((m) => m.id))
    const ev = { sessionID: "ses_empty", agent: "free", kind: "primary", model: { providerID: "opencode", id: "paid-model" } }
    rot.resolveModel(ev)
    expect(ev.model).toEqual({ providerID: "opencode", id: "muse-ember-1.1-free" })
    const rotNull = createFreeRotator(f.ctx, { refreshIntervalMs: 0, log: () => {} }, initial, { refreshCatalog: (async () => null) as any })
    expect(await rotNull.refreshNow()).toMatchObject({ ok: false, reason: "empty_catalog", total: 4 })
  })
  test("a free agent request keeps its selected variant when the rotation stays on that model", async () => {
    const f = makeCtx()
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 0 }, discoverFreeModels(freeModels as any))
    const ev: any = { sessionID: "ses_v", agent: "free", kind: "primary", model: { providerID: "opencode", id: "muse-ember-1.1-free", variant: "high" } }
    rot.resolveModel(ev)
    expect(ev.model).toEqual({ providerID: "opencode", id: "muse-ember-1.1-free", variant: "high" })
    rot.retry({ sessionID: "ses_v", agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free", variant: "high" }, error: { type: "provider.quota" }, decision: { retry: false } })
    const ev2: any = { sessionID: "ses_v", agent: "free", kind: "primary", model: { providerID: "opencode", id: "muse-ember-1.1-free", variant: "high" } }
    rot.resolveModel(ev2)
    expect(ev2.model).toEqual({ providerID: "opencode", id: "flint-v1.1-free" })
    const ev3: any = { sessionID: "ses_v", agent: "free", kind: "primary", model: { providerID: "opencode", id: "flint-v1.1-free", variant: "high" } }
    rot.resolveModel(ev3)
    expect(ev3.model).toEqual({ providerID: "opencode", id: "flint-v1.1-free", variant: "high" })
  })
  test("a tried model is readmitted once its cooldown has expired", () => {
    const f = makeCtx()
    let clock = 0
    const rot = createFreeRotator(f.ctx, { models: ["opencode/a-free", "opencode/b-free"], cooldownMs: 1000, refreshIntervalMs: 0, log: () => {} }, [], { now: () => clock })
    const first = { sessionID: "ses_long", agent: "free", model: { providerID: "opencode", id: "a-free" }, error: { type: "provider.timeout" }, decision: { retry: false } } as any
    rot.retry(first)
    expect(rot.getStatus("ses_long").rotation).toMatchObject({ currentId: "b-free", tried: 1 })
    clock = 5000
    const second = { sessionID: "ses_long", agent: "free", model: { providerID: "opencode", id: "b-free" }, error: { type: "provider.timeout" }, decision: { retry: false } } as any
    rot.retry(second)
    expect(second.decision).toEqual({ retry: true, delay: 100 })
    expect(rot.getStatus("ses_long").rotation).toMatchObject({ currentId: "a-free" })
    // While the earlier model is still cooling it is not readmitted.
    clock = 1500
    const rot2 = createFreeRotator(f.ctx, { models: ["opencode/a-free", "opencode/b-free"], cooldownMs: 10000, refreshIntervalMs: 0, log: () => {} }, [], { now: () => clock })
    rot2.retry({ sessionID: "ses_cool", agent: "free", model: { providerID: "opencode", id: "a-free" }, error: { type: "provider.timeout" }, decision: {} } as any)
    const again = { sessionID: "ses_cool", agent: "free", model: { providerID: "opencode", id: "b-free" }, error: { type: "provider.timeout" }, decision: { retry: true } } as any
    rot2.retry(again)
    expect(again.decision).toEqual({ retry: false })
  })
  test("a late catalog refresh registers the free agent when none was found at setup", async () => {
    const f = makeCtx()
    const catalog = [
      { providerID: "opencode", id: "muse-ember-1.1-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
    ]
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 0, log: () => {} }, [], { refreshCatalog: async () => discoverFreeModels(catalog as any) })
    const cleanup = await rot.setup()
    expect(f.agents.free).toBeUndefined()
    const res = await rot.refreshNow()
    expect(res.ok).toBe(true)
    expect(f.agents.free).toBeTruthy()
    expect(f.agents.free.model).toEqual({ providerID: "opencode", id: "muse-ember-1.1-free" })
    await cleanup()
    expect(f.disposals).toContain("agent")
  })
  test("unload stops any later refresh from registering the agent or mutating models", async () => {
    const f = makeCtx()
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 0, log: () => {} }, [], { refreshCatalog: async () => discoverFreeModels(freeModels as any) })
    const cleanup = await rot.setup()
    await cleanup()
    const res = await rot.refreshNow()
    expect(res).toMatchObject({ ok: false, reason: "disposed", total: 0, added: [], removed: [] })
    expect(f.agents.free).toBeUndefined()
    expect(f.disposals).toEqual(["experimental.model.resolve", "retry"])
  })
  test("with cooldownMs 0, tried models are not readmitted and rotation ends after all are tried", () => {
    const f = makeCtx()
    const rot = createFreeRotator(f.ctx, { models: ["opencode/a-free", "opencode/b-free"], cooldownMs: 0, refreshIntervalMs: 0, log: () => {} }, [], { now: () => 1000 })
    const first = { sessionID: "ses_zero", agent: "free", model: { providerID: "opencode", id: "a-free" }, error: { type: "provider.timeout" }, decision: { retry: false } } as any
    rot.retry(first)
    expect(first.decision.retry).toBe(true)
    const second = { sessionID: "ses_zero", agent: "free", model: { providerID: "opencode", id: "b-free" }, error: { type: "provider.timeout" }, decision: { retry: true } } as any
    rot.retry(second)
    expect(second.decision).toEqual({ retry: false })
  })
  test("explicit models do not refresh from discovery and return a clear reason", async () => {
    const f = makeCtx()
    const rot = createFreeRotator(f.ctx, { models: ["opencode/a-free"], refreshIntervalMs: 0 }, [], { refreshCatalog: async () => [] })
    const res = await rot.refreshNow()
    expect(res).toMatchObject({ ok: false, reason: "explicit_models", total: 1, added: [], removed: [] })
    expect(formatRefreshResult(res)).toContain("reason=explicit_models")
  })

  test("auto-refresh timer runs refresh, unrefs, and is cleared on dispose", async () => {
    const f = makeCtx()
    let scheduled: { fn: () => void; ms: number } | undefined
    let cleared: any
    let calls = 0
    const catalog = [
      { providerID: "opencode", id: "muse-ember-1.1-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
    ]
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 50 }, discoverFreeModels(catalog as any), {
      setInterval: ((fn: () => void, ms: number) => {
        scheduled = { fn, ms }
        return { unref() {} }
      }) as any,
      clearInterval: ((h: any) => { cleared = h }) as any,
      refreshCatalog: async () => {
        calls += 1
        return discoverFreeModels([
          ...catalog,
          { providerID: "opencode", id: "flint-v1.1-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
        ] as any)
      },
    })
    const cleanup = await rot.setup()
    expect(scheduled?.ms).toBe(50)
    scheduled!.fn()
    await new Promise((res) => setTimeout(res, 10))
    expect(calls).toBe(1)
    expect(rot.getStatus().total).toBe(2)
    await cleanup()
    expect(cleared).toBeDefined()
  })

  test("formatStatus is session-ID-free and shows cooling/rotation state", () => {
    const f = makeCtx()
    let clock = 1000
    const rot = createFreeRotator(f.ctx, { cooldownMs: 1000, refreshIntervalMs: 0 }, discoverFreeModels(freeModels as any), { now: () => clock })
    rot.retry({ sessionID: "ses_secret_1", agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota" }, decision: { retry: false } })
    const text = formatStatus(rot.getStatus("ses_secret_1"))
    expect(text).toContain("models=4")
    expect(text).toContain("cooling=1")
    expect(text).toContain("status=cooling")
    expect(text).toContain("lastError=provider.quota")
    expect(text).toContain("rotation provider=opencode current=flint-v1.1-free tried=1")
    expect(text).not.toContain("ses_secret_1")
  })
})


describe("telemetry", () => {
  test("RingBuffer keeps oldest-first order and wraps cleanly at capacity", () => {
    const rb = new RingBuffer<number>(5)
    for (let i = 0; i < 7; i++) rb.push(i)
    expect(rb.size()).toBe(5)
    expect(rb.getAll()).toEqual([2, 3, 4, 5, 6])
    rb.clear()
    expect(rb.size()).toBe(0)
    expect(rb.getAll()).toEqual([])
    expect(() => new RingBuffer<number>(0)).toThrow(/capacity/)
    expect(() => new RingBuffer<number>(1.5)).toThrow(/capacity/)
  })

  test("sanitizeReason strips control characters and caps length", () => {
    expect(sanitizeReason("provider.quota")).toBe("provider.quota")
    expect(sanitizeReason("bad\nreason\twith\u0000control")).toBe("bad reason with control")
    expect(sanitizeReason("   ")).toBeUndefined()
    expect(sanitizeReason(123)).toBeUndefined()
    expect(sanitizeReason("x".repeat(200))?.length).toBe(120)
  })

  test("retry/status expose rotation telemetry with oldest-first events and session filter", () => {
    const f = makeCtx()
    let clock = 1000
    const rot = createFreeRotator(f.ctx, { cooldownMs: 1000, refreshIntervalMs: 0, log: () => {} }, discoverFreeModels(freeModels as any), { now: () => clock })
    const ev = { sessionID: "ses_1", agent: "free", kind: "primary", model: { providerID: "opencode", id: "" } }
    rot.resolveModel(ev)
    expect(ev.model!.id).toBe("muse-ember-1.1-free")
    rot.retry({ sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota" }, attempt: 1, decision: { retry: false } })
    rot.retry({ sessionID: "ses_2", agent: "free", model: { providerID: "opencode", id: "flint-v1.1-free" }, error: { type: "provider.rate-limit" }, attempt: 2, decision: { retry: false } })
    rot.retry({ sessionID: "ses_3", agent: "free", model: { providerID: "opencode", id: "hy4-flash-free" }, error: { type: "provider.quota" }, attempt: 3, decision: { retry: false } })
    const all = rot.getTelemetry()
    expect(all.map((e) => e.kind)).toEqual([
      "rotate-attempt",
      "rotate-success",
      "rotate-attempt",
      "rotate-success",
      "rotate-attempt",
      "cooldown-skip",
      "cooldown-skip",
      "rotate-success",
    ])
    expect(all[0]).toMatchObject({ kind: "rotate-attempt", agent: "free", from: "muse-ember-1.1-free", reason: "provider.quota", provider: "opencode", attempt: 1, triedCount: 1, sessionID: "ses_1" })
    expect(all[1]).toMatchObject({ kind: "rotate-success", from: "muse-ember-1.1-free", to: "flint-v1.1-free" })
    expect(all[5]).toMatchObject({ kind: "cooldown-skip", to: "muse-ember-1.1-free", reason: "cooling" })
    expect(rot.getTelemetry("ses_1").every((e) => e.sessionID === "ses_1")).toBe(true)
    expect(rot.getTelemetry("ses_1").length).toBe(2)
    expect(rot.getTelemetry("missing")).toEqual([])
    const status = rot.getStatus("ses_1")
    expect(status.telemetry?.capacity).toBe(TELEMETRY_CAPACITY)
    expect(status.telemetry?.size).toBe(8)
    expect(status.telemetry?.recent.map((e) => e.kind)).toEqual(all.map((e) => e.kind))
    expect(formatStatus(status)).toContain("telemetry capacity=100 size=8 recentKinds=rotate-success,rotate-attempt,cooldown-skip,cooldown-skip,rotate-success")
  })

  test("exhausted, catalog-refresh, and unload events are recorded; buffer remains bounded", async () => {
    const f = makeCtx()
    let catalog = [
      { providerID: "opencode", id: "muse-ember-1.1-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
      { providerID: "opencode", id: "flint-v1.1-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
    ]
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 0, cooldownMs: 0, log: () => {} }, discoverFreeModels(catalog as any), {
      refreshCatalog: async () => discoverFreeModels(catalog as any),
    })
    const cleanup = await rot.setup()
    const r1: any = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota" }, decision: { retry: false } }
    rot.retry(r1)
    const r2: any = { sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "flint-v1.1-free" }, error: { type: "provider.quota" }, decision: { retry: false } }
    rot.retry(r2)
    expect(r2.decision).toEqual({ retry: false })
    const refreshed = await rot.refreshNow()
    expect(refreshed.ok).toBe(true)
    await cleanup()
    const kinds = rot.getTelemetry().map((e) => e.kind)
    expect(kinds).toContain("rotate-attempt")
    expect(kinds).toContain("rotate-success")
    expect(kinds).toContain("exhausted")
    expect(kinds).toContain("catalog-refresh")
    expect(kinds).toContain("unload")
    // Bounded buffer: capacity 100, oldest-first after wrap.
    for (let i = 0; i < 130; i++) {
      rot.retry({ sessionID: `ses_${i}`, agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota" }, decision: { retry: false } })
    }
    const recent = rot.getTelemetry()
    expect(recent.length).toBe(TELEMETRY_CAPACITY)
    expect(rot.getStatus().telemetry?.size).toBe(TELEMETRY_CAPACITY)
    expect(recent[recent.length - 1].sessionID).toBe("ses_129")
  })
})

describe("health/refresh UX and edge cases", () => {
  const two = [
    { providerID: "opencode", id: "a-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
    { providerID: "opencode", id: "b-free", enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] },
  ]
  const mk = (id: string) => ({ providerID: "opencode", id, enabled: true, capabilities: { tools: true }, cost: [{ input: 0, output: 0 }] })

  test("free agent picker follows catalog changes when the host re-runs the transform", async () => {
    const f = makeCtx()
    let catalog = [mk("a-free"), mk("b-free")]
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 0, log: () => {} }, discoverFreeModels(catalog as any), { refreshCatalog: async () => discoverFreeModels(catalog as any) })
    await rot.setup()
    expect(f.agents.free.model).toEqual({ providerID: "opencode", id: "a-free" })
    expect(f.getReloads()).toBe(0)
    // a-free disappears: the picker moves to the next model on the host's next transform pass.
    catalog = [mk("b-free"), mk("c-free")]
    const res = await rot.refreshNow()
    expect(res.removed).toEqual(["opencode/a-free"])
    expect(f.getReloads()).toBe(1)
    expect(f.rerunAgentTransform().free.model).toEqual({ providerID: "opencode", id: "b-free" })
    // An unchanged picker does not trigger reloads.
    catalog = [mk("b-free"), mk("c-free"), mk("d-free")]
    await rot.refreshNow()
    expect(f.getReloads()).toBe(1)
    expect(rot.getStatus().agentRegistered).toBe(true)
  })

  test("picker skips a cooling model after refresh and never touches a user-defined agent", async () => {
    const f = makeCtx()
    let clock = 0
    const catalog = [mk("a-free"), mk("b-free")]
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 0, cooldownMs: 1000, log: () => {} }, discoverFreeModels(catalog as any), { now: () => clock, refreshCatalog: async () => discoverFreeModels(catalog as any) })
    await rot.setup()
    rot.retry({ sessionID: "s", agent: "free", model: { providerID: "opencode", id: "a-free" }, error: { type: "provider.quota" }, decision: { retry: false } } as any)
    expect(rot.getStatus().models.find((m) => m.id === "a-free")).toMatchObject({ cooling: true, cooldownRemainingMs: 1000 })
    await rot.refreshNow()
    expect(f.getReloads()).toBe(1)
    expect(f.rerunAgentTransform().free.model).toEqual({ providerID: "opencode", id: "b-free" })
    // A user-defined `free` agent is always left alone, on every pass.
    const g = makeCtx()
    g.agents.free = { id: "free", name: "Mine", mode: "primary", model: { providerID: "opencode", id: "custom" } }
    const rot2 = createFreeRotator(g.ctx, { refreshIntervalMs: 0, log: () => {} }, discoverFreeModels(catalog as any), { refreshCatalog: async () => discoverFreeModels(catalog as any) })
    await rot2.setup()
    await rot2.refreshNow()
    expect(g.rerunAgentTransform({ free: g.agents.free }).free).toEqual(g.agents.free)
    expect(g.getReloads()).toBe(0)
  })

  test("malformed, empty and null catalogs fail closed with distinct reasons; a later good refresh recovers", async () => {
    const f = makeCtx()
    let next: any = [{ providerID: "opencode", id: "a-free" }, { providerID: "opencode", id: "b-free" }]
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 0, log: () => {} }, discoverFreeModels(two as any), {
      refreshCatalog: async () => (typeof next === "function" ? next() : next),
    })
    next = [{ providerID: "opencode", id: "ok-free" }, "not-a-ref"] as any
    let res = await rot.refreshNow()
    expect(res).toMatchObject({ ok: false, reason: "malformed_catalog", total: 2 })
    expect(rot.getStatus()).toMatchObject({ total: 2, lastRefreshError: "malformed_catalog" })
    expect(rot.config.models.map((m) => m.id)).toEqual(["a-free", "b-free"])
    next = null
    expect(await rot.refreshNow()).toMatchObject({ ok: false, reason: "empty_catalog" })
    next = [] as any
    expect(await rot.refreshNow()).toMatchObject({ ok: false, reason: "empty_catalog" })
    expect(rot.getTelemetry().filter((e) => e.kind === "catalog-refresh").map((e) => e.reason)).toEqual(["malformed_catalog", "empty_catalog", "empty_catalog"])
    // Late recovery clears the error and applies the new catalog.
    next = discoverFreeModels([mk("c-free"), mk("d-free")] as any)
    res = await rot.refreshNow()
    expect(res).toMatchObject({ ok: true, total: 2, added: ["opencode/c-free", "opencode/d-free"], removed: ["opencode/a-free", "opencode/b-free"] })
    expect(rot.getStatus()).toMatchObject({ lastRefreshError: undefined, lastRefreshAgeMs: 0 })
    expect(() => rot.applyCatalog(["bad"] as any)).toThrow(MalformedCatalogError)
  })

  test("duplicate and variant-only catalog refs collapse to one rotation id", async () => {
    const f = makeCtx()
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 0, log: () => {} }, [], {
      refreshCatalog: async () => [
        { providerID: "opencode", id: "a-free" },
        { providerID: "opencode", id: "a-free", variant: "high" },
        { providerID: "opencode", id: "a-free" },
        { providerID: "opencode-go", id: "g-free" },
      ],
    })
    await rot.setup()
    const res = await rot.refreshNow()
    expect(res.total).toBe(2)
    expect(rot.config.byProvider.get("opencode")).toEqual(["a-free"])
    expect(rot.getStatus().models.map((m) => m.ref)).toEqual(["opencode/a-free", "opencode-go/g-free"])
    expect(rot.getStatus().providers).toEqual([{ providerID: "opencode", ids: ["a-free"] }, { providerID: "opencode-go", ids: ["g-free"] }])
  })

  test("concurrent refresh calls share one catalog read and one result", async () => {
    const f = makeCtx()
    let reads = 0
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 0, log: () => {} }, [], {
      refreshCatalog: async () => { reads += 1; await new Promise((r) => setTimeout(r, 5)); return discoverFreeModels(two as any) },
    })
    await rot.setup()
    const [a, b] = await Promise.all([rot.refreshNow(), rot.refreshNow()])
    expect(reads).toBe(1)
    expect(a).toBe(b)
    expect(a.ok).toBe(true)
    // The agent was not registered at setup (no models), so there is no picker to reload; the transform
    // registers now and reads the current picker when the host runs it.
    expect(f.getReloads()).toBe(0)
    expect(f.agents.free.model).toEqual({ providerID: "opencode", id: "a-free" })
  })

  test("hook errors never escape: odd variants and malformed events leave requests untouched", async () => {
    const f = makeCtx()
    const logs: string[] = []
    const rot = createFreeRotator(f.ctx, { log: (m) => logs.push(m) }, discoverFreeModels(freeModels as any))
    await rot.setup()
    const odd: any = { sessionID: "s", agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free", variant: 7 } }
    rot.resolveModel(odd)
    expect(odd.model).toEqual({ providerID: "opencode", id: "muse-ember-1.1-free" })
    expect(() => rot.resolveModel(null as any)).not.toThrow()
    expect(() => rot.retry(Object.create(null) as any)).not.toThrow()
    const decision: any = { sessionID: "s", agent: "free", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota" }, decision: { retry: false } }
    Object.defineProperty(decision, "decision", { get() { throw new Error("boom") }, set() { throw new Error("boom") } })
    expect(() => rot.retry(decision)).not.toThrow()
    expect(logs.join("\n")).toContain("hook error")
  })

  test("status reports healthy vs cooling, remaining cooldown, groups, route agents, refresh age and telemetry counts", async () => {
    const f = makeCtx()
    let clock = 1000
    const rot = createFreeRotator(f.ctx, { cooldownMs: 1000, refreshIntervalMs: 0, extraAgents: ["free-worker", "free-scout"], log: () => {} }, discoverFreeModels(freeModels as any), {
      now: () => clock,
      refreshCatalog: async () => discoverFreeModels(freeModels as any),
    })
    await rot.setup()
    await rot.refreshNow()
    rot.retry({ sessionID: "ses_secret_1", agent: "free-scout", model: { providerID: "opencode", id: "hy4-flash-free" }, error: { type: "provider.quota" }, decision: { retry: false } } as any)
    rot.retry({ sessionID: "ses_secret_2", agent: "free-worker", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, error: { type: "provider.quota" }, decision: { retry: false } } as any)
    clock = 1400
    const status = rot.getStatus("ses_secret_1")
    expect(status).toMatchObject({ total: 4, healthy: 2, cooling: 2, routeAgents: ["free", "free-worker", "free-scout"], agentRegistered: true, lastRefreshAgeMs: 400 })
    expect(status.models.find((m) => m.id === "hy4-flash-free")).toMatchObject({ cooling: true, cooldownRemainingMs: 600 })
    expect(status.telemetry?.summary).toEqual({ "catalog-refresh": 1, "rotate-attempt": 2, "rotate-success": 2 })
    expect(summarizeTelemetry([])).toEqual({})
    const text = formatStatus(status)
    expect(text).toContain("models=4 healthy=2 cooling=2")
    expect(text).toContain("cooldownRemainingMs=600")
    expect(text).toContain("providers opencode=3 opencode-go=1")
    expect(text).toContain("routeAgents=free,free-worker,free-scout agentRegistered=true")
    expect(text).toContain("lastRefreshAgeMs=400")
    expect(text).toContain("counts=catalog-refresh:1,rotate-attempt:2,rotate-success:2")
    expect(text).not.toContain("ses_secret")
    expect(formatStatus(rot.getStatus()).rotation).toBeUndefined()
    expect(formatStatus(rot.getStatus())).toContain("rotation none")
  })

  test("a catalog that removes cooling or tried models repairs sessions and keeps status rows aligned", async () => {
    const f = makeCtx()
    let catalog = [mk("a-free"), mk("b-free"), mk("c-free")]
    const rot = createFreeRotator(f.ctx, { refreshIntervalMs: 0, cooldownMs: 0, log: () => {} }, discoverFreeModels(catalog as any), { refreshCatalog: async () => discoverFreeModels(catalog as any) })
    await rot.setup()
    const fail = (id: string) => rot.retry({ sessionID: "s", agent: "free", model: { providerID: "opencode", id: id }, error: { type: "provider.timeout" }, decision: { retry: false } } as any)
    fail("a-free")
    fail("b-free")
    expect(rot.getStatus("s").rotation).toMatchObject({ currentId: "c-free", tried: 2 })
    catalog = [mk("c-free"), mk("d-free")]
    await rot.refreshNow()
    expect(rot.getStatus("s").rotation).toMatchObject({ currentId: "c-free", tried: 0 })
    expect(rot.getStatus().models.map((m) => m.id)).toEqual(["c-free", "d-free"])
    expect(rot.getStatus().total).toBe(2)
    // With every model tried and no cooldown, rotation ends instead of looping (bounded per turn by the group size).
    const d: any = { sessionID: "s", agent: "free", model: { providerID: "opencode", id: "c-free" }, error: { type: "provider.timeout" }, decision: { retry: true } }
    rot.retry(d)
    expect(d.decision).toEqual({ retry: true, delay: 100 })
    const e: any = { sessionID: "s", agent: "free", model: { providerID: "opencode", id: "d-free" }, error: { type: "provider.timeout" }, decision: { retry: true } }
    rot.retry(e)
    expect(e.decision).toEqual({ retry: false })
  })

  test("persistHealth is opt-in, stores only counters and deadlines, and restores them after a reload", async () => {
    const f = makeCtx()
    const store = new Map<string, unknown>()
    const storage = { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => { store.set(k, v) }, remove: async (k: string) => { store.delete(k) } }
    const logs: string[] = []
    // Default: nothing is written.
    const plain = createFreeRotator(f.ctx, { log: (m) => logs.push(m) }, discoverFreeModels(two as any), { storage })
    await plain.setup()
    plain.retry({ sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "a-free" }, error: { type: "provider.quota" }, decision: { retry: false } } as any)
    await plain.saveHealth()
    expect(store.size).toBe(0)
    let clock = 1000
    const rot = createFreeRotator(f.ctx, { cooldownMs: 5000, persistHealth: true, log: (m) => logs.push(m) }, discoverFreeModels(two as any), { now: () => clock, storage })
    await rot.loadHealth()
    await rot.setup()
    rot.retry({ sessionID: "ses_1", agent: "free", model: { providerID: "opencode", id: "a-free" }, error: { type: "provider.quota" }, decision: { retry: false } } as any)
    rot.resolveModel({ sessionID: "ses_x", agent: "free", model: { providerID: "opencode", id: "a-free", variant: "high" } } as any)
    await new Promise((r) => setTimeout(r, 5))
    const saved = JSON.parse(JSON.stringify(store.get("opencode.free-models:health:v1")))
    expect(saved).toEqual({ version: 1, savedAt: 1000, models: { "opencode/a-free": { failures: 1, successes: 0, consecutiveFailures: 1, cooldownUntil: 6000, lastError: "provider.quota" } } })
    expect(JSON.stringify(saved)).not.toContain("ses_")
    // A new instance restores the cooldown; a deadline far in the future (clock moved back) is clamped to one cooldown.
    clock = 2000
    const again = createFreeRotator(f.ctx, { cooldownMs: 5000, persistHealth: true, log: () => {} }, discoverFreeModels(two as any), { now: () => clock, storage })
    await again.loadHealth()
    expect(again.getStatus().models.find((m) => m.id === "a-free")).toMatchObject({ cooling: true, failures: 1, cooldownRemainingMs: 4000, lastError: "provider.quota" })
    clock = 100
    const skewed = createFreeRotator(f.ctx, { cooldownMs: 5000, persistHealth: true, log: () => {} }, discoverFreeModels(two as any), { now: () => clock, storage })
    await skewed.loadHealth()
    expect(skewed.getStatus().models.find((m) => m.id === "a-free")?.cooldownRemainingMs).toBe(5000)
    // Unknown versions and malformed entries are ignored rather than trusted.
    for (const bad of [{ version: 2, models: { "opencode/a-free": { failures: 99 } } }, { version: 1, models: { "opencode/a-free": { failures: "x", successes: 0, consecutiveFailures: 0, cooldownUntil: 0 } } }, "nope"]) {
      store.set("opencode.free-models:health:v1", bad)
      const r = createFreeRotator(f.ctx, { persistHealth: true, log: () => {} }, discoverFreeModels(two as any), { storage })
      await r.loadHealth()
      expect(r.getStatus().models.find((m) => m.id === "a-free")?.failures).toBe(0)
    }
  })

  test("storage failures never affect rotation", async () => {
    const f = makeCtx()
    const logs: string[] = []
    // Unreadable storage: health stays in memory and no further writes are attempted.
    const unreadable = { get: async () => { throw new Error("disk") }, set: async () => { throw new Error("disk") }, remove: async () => {} }
    const rot = createFreeRotator(f.ctx, { persistHealth: true, log: (m) => logs.push(m) }, discoverFreeModels(two as any), { storage: unreadable })
    const cleanup = await rot.setup()
    const ev: any = { sessionID: "s", agent: "free", model: { providerID: "opencode", id: "a-free" }, error: { type: "provider.quota" }, decision: { retry: false } }
    rot.retry(ev)
    expect(ev.decision).toEqual({ retry: true, delay: 100 })
    await new Promise((r) => setTimeout(r, 5))
    await cleanup()
    expect(logs.join("\n")).toContain("storage_read_error")
    // Writable-but-failing storage: rotation continues and only a reason code is logged.
    const writes: string[] = []
    const failingWrites = { get: async () => undefined, set: async () => { throw new Error("secret disk path") }, remove: async () => {} }
    const rot2 = createFreeRotator(f.ctx, { persistHealth: true, log: (m) => writes.push(m) }, discoverFreeModels(two as any), { storage: failingWrites })
    await rot2.setup()
    const ev2: any = { sessionID: "s", agent: "free", model: { providerID: "opencode", id: "a-free" }, error: { type: "provider.quota" }, decision: { retry: false } }
    rot2.retry(ev2)
    expect(ev2.decision).toEqual({ retry: true, delay: 100 })
    await new Promise((r) => setTimeout(r, 5))
    await rot2.saveHealth()
    expect(writes.join("\n")).toContain("storage_write_error")
    expect([...logs, ...writes].join("\n")).not.toContain("disk")
    expect(() => normalizeOptions({ persistHealth: "yes" })).toThrow(/persistHealth/)
    expect(normalizeOptions({}, []).persistHealth).toBe(false)
  })
})
