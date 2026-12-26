import { describe, expect, test } from "bun:test"
import { createFreeRotator, discoverFreeModels, isRotateError, normalizeOptions } from "./logic.ts"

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
  let subscribed: any = null
  let aborted = false
  const eventQueue: any[] = []
  let wake: (() => void) | undefined
  const ctx: any = {
    model: { async list(input: any) { return { data: models } } },
    agent: {
      async transform(cb: any) {
        cb({ get: (id: string) => agents[id], update: (id: string, fn: any) => { if (!agents[id]) agents[id] = { id, name: id, mode: "primary" }; fn(agents[id]) } })
        return { dispose() { disposals.push("agent") } }
      },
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
  return { ctx, hooks, agents, disposals, push, getSubscribed: () => subscribed, isAborted: () => aborted }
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
    expect(f.agents.free.mode).toBe("primary")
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
