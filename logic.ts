export type ModelRef = {
  providerID: string
  id: string
  variant?: string
}

export type ModelInfoLike = {
  providerID?: string
  id?: string
  modelID?: string
  name?: string
  enabled?: boolean
  capabilities?: { tools?: boolean }
  cost?: unknown
  variants?: unknown
}

export const FREE_PROVIDERS = new Set(["opencode", "opencode-go"])
export const FREE_AGENT = "free"

export const STRONG_AND_TRANSIENT_ERROR_TYPES = [
  "provider.quota",
  "provider.go-active",
  "provider.go-access",
  "provider.go-limit",
  "provider.free-limit",
  "provider.budget-limit",
  "provider.model-budget-limit",
  "provider.chatgpt-limit",
  "provider.chatgpt-workspace-limit",
  "provider.auth",
  "provider.no-route",
  "provider.unsupported-operation",
  "provider.rate-limit",
  "provider.internal",
  "provider.transport",
  "provider.timeout",
  "provider.unknown",
  "provider.invalid-output",
] as const

export type FreeOptions = {
  agent?: string
  models?: Array<string | ModelRef>
  errors?: string[]
  retryDelayMs?: number
  registerAgent?: boolean
  log?: (message: string) => void
}

export type NormalizedFreeOptions = {
  agent: string
  models: ModelRef[]
  byProvider: Map<string, string[]>
  errors: Set<string>
  retryDelayMs: number
  registerAgent: boolean
}

function normVariant(variant: string | undefined): string | undefined {
  if (variant === undefined) return undefined
  const v = variant.trim()
  if (!v || v === "default") return undefined
  return v
}

export function formatModel(model: ModelRef | undefined): string {
  if (!model) return "(none)"
  const v = normVariant(model.variant)
  return `${model.providerID}/${model.id}${v ? `#${v}` : ""}`
}

export function parseModelRef(raw: unknown, where: string): ModelRef {
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    const slash = trimmed.indexOf("/")
    if (slash <= 0 || slash !== trimmed.lastIndexOf("/")) throw new Error(`${where}: invalid model reference ${JSON.stringify(raw)}; expected provider/model[#variant]`)
    const providerID = trimmed.slice(0, slash)
    let rest = trimmed.slice(slash + 1)
    if (!providerID || /\s/.test(providerID)) throw new Error(`${where}: invalid model reference ${JSON.stringify(raw)}`)
    let variant: string | undefined
    const hash = rest.lastIndexOf("#")
    if (hash >= 0) {
      variant = rest.slice(hash + 1)
      rest = rest.slice(0, hash)
      if (!variant || /\s/.test(variant)) throw new Error(`${where}: invalid variant in ${JSON.stringify(raw)}`)
    }
    const id = rest
    if (!id || /\s/.test(id) || id.includes("#")) throw new Error(`${where}: invalid model reference ${JSON.stringify(raw)}`)
    const out: ModelRef = { providerID, id }
    const nv = normVariant(variant)
    if (nv) out.variant = nv
    return out
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>
    const providerID = obj.providerID
    const id = obj.id
    const variant = obj.variant
    if (typeof providerID !== "string" || !providerID || /\s/.test(providerID) || providerID.includes("/")) throw new Error(`${where}: invalid providerID`)
    if (typeof id !== "string" || !id || /\s/.test(id) || id.includes("#")) throw new Error(`${where}: invalid model id`)
    if (variant !== undefined && (typeof variant !== "string" || !variant || /\s/.test(variant))) throw new Error(`${where}: invalid variant`)
    const out: ModelRef = { providerID, id }
    const nv = normVariant(variant)
    if (nv) out.variant = nv
    return out
  }
  throw new Error(`${where}: expected a model string or {providerID,id,variant?}`)
}

function isZeroInputCost(cost: unknown): boolean {
  if (!Array.isArray(cost) || cost.length === 0) return false
  return cost.every((tier) => tier && typeof tier === "object" && (tier as { input?: unknown }).input === 0)
}

/** Free models per OpenCode docs: an opencode/opencode-go model with no input price, enabled and tools-capable. */
export function discoverFreeModels(models: readonly ModelInfoLike[] | null | undefined): ModelRef[] {
  if (!Array.isArray(models)) return []
  const seen = new Set<string>()
  const out: ModelRef[] = []
  for (const item of models) {
    if (!item || typeof item !== "object") continue
    const providerID = item.providerID
    const id = typeof item.id === "string" && item.id ? item.id : typeof item.modelID === "string" ? item.modelID : undefined
    if (!providerID || !FREE_PROVIDERS.has(providerID) || !id) continue
    if (item.enabled !== true) continue
    if (item.capabilities?.tools !== true) continue
    if (!isZeroInputCost(item.cost)) continue
    const key = `${providerID}/${id}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ providerID, id })
  }
  return out
}

export function normalizeOptions(raw: unknown, discovered: readonly ModelRef[] = []): NormalizedFreeOptions {
  const options = raw === undefined || raw === null ? {} : raw
  if (typeof options !== "object" || Array.isArray(options)) throw new Error("options must be an object")
  const opts = options as Record<string, unknown>
  const allowed = new Set(["agent", "models", "errors", "retryDelayMs", "registerAgent", "log"])
  for (const key of Object.keys(opts)) if (!allowed.has(key)) throw new Error(`unknown option ${JSON.stringify(key)}`)
  const agent = opts.agent === undefined ? FREE_AGENT : opts.agent
  if (typeof agent !== "string" || !agent || /\s/.test(agent)) throw new Error("agent must be a non-empty agent id")
  if (opts.registerAgent !== undefined && typeof opts.registerAgent !== "boolean") throw new Error("registerAgent must be a boolean")
  const retryDelayMs = opts.retryDelayMs === undefined ? 100 : opts.retryDelayMs
  if (typeof retryDelayMs !== "number" || !Number.isFinite(retryDelayMs) || retryDelayMs < 0) throw new Error("retryDelayMs must be a non-negative number")
  let models: ModelRef[]
  if (opts.models !== undefined) {
    if (!Array.isArray(opts.models)) throw new Error("models must be an array of provider/model references")
    const seen = new Set<string>()
    models = []
    for (let i = 0; i < opts.models.length; i++) {
      const model = parseModelRef(opts.models[i], `models[${i}]`)
      const key = formatModel(model)
      if (seen.has(key)) throw new Error(`models[${i}]: duplicate model ${key}`)
      seen.add(key)
      models.push(model)
    }
  } else {
    models = discovered.slice()
  }
  const byProvider = new Map<string, string[]>()
  for (const model of models) {
    const list = byProvider.get(model.providerID) ?? []
    if (!list.includes(model.id)) list.push(model.id)
    byProvider.set(model.providerID, list)
  }
  let errors = new Set<string>(STRONG_AND_TRANSIENT_ERROR_TYPES)
  if (opts.errors !== undefined) {
    if (!Array.isArray(opts.errors) || opts.errors.length === 0 || opts.errors.some((e) => typeof e !== "string" || !e)) {
      throw new Error("errors must be a non-empty array of provider error types")
    }
    errors = new Set(opts.errors as string[])
  }
  return {
    agent,
    models,
    byProvider,
    errors,
    retryDelayMs,
    registerAgent: opts.registerAgent !== false,
  }
}

export function isRotateError(error: unknown, errors: ReadonlySet<string>): boolean {
  if (!error || typeof error !== "object") return false
  const type = (error as { type?: unknown }).type
  return typeof type === "string" && errors.has(type)
}

type RotationState = { providerID: string; currentId: string; tried: Set<string> }

type AgentInfoLike = {
  name?: string
  description?: string
  mode?: string
  model?: ModelRef
}

type RegistrationLike = { dispose?: () => void | Promise<void> }

type ContextLike = {
  agent?: { transform(callback: (editor: { get(id: string): AgentInfoLike | undefined; update(id: string, update: (agent: AgentInfoLike) => void): void }) => void): Promise<RegistrationLike> }
  session: {
    hook(name: string, callback: (event: any) => any, options?: any): Promise<RegistrationLike>
  }
  event?: {
    subscribe(options: { types: string[]; signal: AbortSignal }): AsyncIterable<{ type: string; data?: { sessionID?: string } }>
  }
}

export function createFreeRotator(ctx: ContextLike, rawOptions: unknown, discovered: readonly ModelRef[] = []) {
  const config = normalizeOptions(rawOptions, discovered)
  const log = (rawOptions as FreeOptions | undefined)?.log ?? ((message: string) => console.error(message))
  const states = new Map<string, RotationState>()
  const first = config.models[0]

  function idsFor(providerID: string | undefined): string[] {
    if (!providerID) return []
    return config.byProvider.get(providerID) ?? []
  }

  function ensureState(sessionID: string, providerID: string, selectedId?: string): RotationState | undefined {
    const ids = idsFor(providerID)
    if (ids.length === 0) return undefined
    let st = states.get(sessionID)
    if (!st || st.providerID !== providerID) {
      const start = selectedId && ids.includes(selectedId) ? selectedId : ids[0]
      st = { providerID, currentId: start, tried: new Set() }
      states.set(sessionID, st)
    } else if (!ids.includes(st.currentId)) {
      st.currentId = ids[0]
    }
    return st
  }

  function resolveModel(event: { sessionID?: string; agent?: string; kind?: string; model?: ModelRef }): void {
    if (!event || event.agent !== config.agent) return
    const sid = event.sessionID
    const model = event.model
    if (!sid || !model || typeof model.providerID !== "string") return
    const st = ensureState(sid, model.providerID, model.id)
    if (!st) return
    event.model = { providerID: st.providerID, id: st.currentId }
  }

  function retry(event: { sessionID?: string; agent?: string; model?: ModelRef; error?: unknown; attempt?: number; decision?: { retry?: boolean; delay?: number } }): void {
    if (!event || event.agent !== config.agent) return
    if (!isRotateError(event.error, config.errors)) return
    const sid = event.sessionID
    const model = event.model
    if (!sid || !model || typeof model.providerID !== "string") return
    const ids = idsFor(model.providerID)
    if (ids.length === 0) return
    const st = ensureState(sid, model.providerID, model.id)
    if (!st) return
    const failedId = ids.includes(model.id) ? model.id : st.currentId
    st.providerID = model.providerID
    st.tried.add(failedId)
    const startIndex = Math.max(0, ids.indexOf(failedId))
    let next: string | undefined
    for (let step = 1; step <= ids.length; step++) {
      const candidate = ids[(startIndex + step) % ids.length]
      if (!st.tried.has(candidate)) { next = candidate; break }
    }
    if (!next) {
      if (event.decision) event.decision = { retry: false }
      log(`[free-models] exhausted agent=${config.agent} tried=${st.tried.size} reason=${String((event.error as { type?: unknown })?.type ?? "error")}`)
      return
    }
    st.currentId = next
    if (event.decision) event.decision = { retry: true, delay: config.retryDelayMs }
    log(`[free-models] rotating agent=${config.agent} ${failedId} -> ${next} reason=${String((event.error as { type?: unknown })?.type ?? "error")}`)
  }

  async function setup(): Promise<() => Promise<void>> {
    const registrations: RegistrationLike[] = []
    if (config.registerAgent && ctx.agent && first) {
      const reg = await ctx.agent.transform((editor) => {
        if (editor.get(config.agent)) return
        editor.update(config.agent, (agent) => {
          agent.name = "Free"
          agent.description = "Free-model agent: rotates across free OpenCode models until one works"
          agent.mode = "primary"
          agent.model = { providerID: first.providerID, id: first.id }
        })
      })
      registrations.push(reg)
    }
    if (!first) log("[free-models] no free models available; hooks installed without targets")
    registrations.push(await ctx.session.hook("experimental.model.resolve", resolveModel as any))
    registrations.push(await ctx.session.hook("retry", retry as any))
    const controller = new AbortController()
    if (ctx.event?.subscribe) {
      void (async () => {
        try {
          for await (const event of ctx.event!.subscribe({
            types: [
              "session.execution.succeeded",
              "session.execution.interrupted",
              "session.inbox.delivered",
              "session.inbox.enqueued",
              "session.model.selected",
              "session.archived",
            ],
            signal: controller.signal,
          })) {
            const sid = event.data?.sessionID
            if (!sid) continue
            if (event.type === "session.model.selected" || event.type === "session.archived") {
              states.delete(sid)
            } else {
              const st = states.get(sid)
              st?.tried.clear()
            }
          }
        } catch {
          if (!controller.signal.aborted) log("[free-models] event stream ended reason=stream_error")
        }
      })()
    }
    return async () => {
      controller.abort()
      for (const reg of registrations) {
        try { await reg.dispose?.() } catch {}
      }
    }
  }

  return { config, setup, resolveModel, retry, states, log }
}

export async function attachFreeModels(ctx: ContextLike, rawOptions: unknown, discovered: readonly ModelRef[]): Promise<() => Promise<void>> {
  const rotator = createFreeRotator(ctx, rawOptions, discovered)
  return rotator.setup()
}
