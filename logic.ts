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
  extraAgents?: string[]
  models?: Array<string | ModelRef>
  errors?: string[]
  retryDelayMs?: number
  registerAgent?: boolean
  cooldownMs?: number
  refreshIntervalMs?: number
  persistHealth?: boolean
  log?: (message: string) => void
}

export type NormalizedFreeOptions = {
  agent: string
  routeAgents: string[]
  models: ModelRef[]
  byProvider: Map<string, string[]>
  errors: Set<string>
  retryDelayMs: number
  registerAgent: boolean
  cooldownMs: number
  refreshIntervalMs: number
  explicitModels: boolean
  persistHealth: boolean
}

/** Namespaced key for opt-in durable health in the host's plugin storage. No session ids or prompts are stored. */
export const HEALTH_STORAGE_KEY = "opencode.free-models:health:v1"
const HEALTH_STORAGE_VERSION = 1

export type ModelHealth = {
  failures: number
  successes: number
  consecutiveFailures: number
  cooldownUntil: number
  lastError?: string
  lastFailureAt?: number
  lastSuccessAt?: number
}

export type StorageLike = {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
}

export type RotatorDeps = {
  now?: () => number
  setInterval?: (fn: () => void, ms: number) => any
  clearInterval?: (handle: any) => void
  refreshCatalog?: () => Promise<ModelRef[]>
  /** Durable key/value storage (the host's `ctx.storage`); used only when `persistHealth` is enabled. */
  storage?: StorageLike
}

/** Thrown when a refreshed catalog contains entries that are not valid model references. */
export class MalformedCatalogError extends Error {
  constructor(public readonly index: number, cause: unknown) {
    super(`catalog[${index}] is not a valid model reference: ${cause instanceof Error ? cause.message : String(cause)}`)
  }
}

export type RefreshResult = {
  ok: boolean
  reason?: string
  total: number
  added: string[]
  removed: string[]
  models: string[]
  lastRefreshAt?: number
}

export type ModelStatus = {
  ref: string
  providerID: string
  id: string
  cooling: boolean
  cooldownUntil?: number
  /** Remaining cooldown in milliseconds while cooling (0 once expired). */
  cooldownRemainingMs?: number
  failures: number
  successes: number
  consecutiveFailures: number
  lastError?: string
  lastFailureAt?: number
  lastSuccessAt?: number
}

export const TELEMETRY_CAPACITY = 100

export type TelemetryKind = "rotate-attempt" | "rotate-success" | "exhausted" | "cooldown-skip" | "catalog-refresh" | "unload"

export type TelemetryEvent = {
  timestamp: number
  kind: TelemetryKind
  agent?: string
  from?: string
  to?: string
  reason?: string
  provider?: string
  attempt?: number
  triedCount?: number
  sessionID?: string
}

export type FreeStatus = {
  agent: string
  explicitModels: boolean
  total: number
  healthy: number
  cooling: number
  models: ModelStatus[]
  /** Rotation groups: one entry per provider with its ordered model ids. */
  providers: Array<{ providerID: string; ids: string[] }>
  /** The primary agent plus `extraAgents`, all routed through rotation. */
  routeAgents: string[]
  agentRegistered: boolean
  refreshIntervalMs: number
  cooldownMs: number
  lastRefreshAt?: number
  /** Milliseconds since the last successful refresh; absent when it never succeeded. */
  lastRefreshAgeMs?: number
  lastRefreshError?: string
  rotation?: { providerID: string; currentId: string; tried: number }
  telemetry?: {
    capacity: number
    size: number
    recent: TelemetryEvent[]
    /** Count of buffered events per kind. */
    summary: Record<string, number>
  }
}

export function summarizeTelemetry(events: readonly TelemetryEvent[]): Record<string, number> {
  const summary: Record<string, number> = {}
  for (const event of events) summary[event.kind] = (summary[event.kind] ?? 0) + 1
  return summary
}

function normVariant(variant: string | undefined): string | undefined {
  // Defensive: hosts pass a string, but a non-string variant must never make a hook throw.
  if (typeof variant !== "string") return undefined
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

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
}

export function sanitizeReason(value: unknown, max = 120): string | undefined {
  if (typeof value !== "string") return undefined
  // Strip control chars (including newlines) and cap length to avoid leaking secrets/customer text.
  const cleaned = value.replace(/[\x00-\x1f\x7f]+/g, " ").trim()
  if (!cleaned) return undefined
  return cleaned.length > max ? cleaned.slice(0, max) : cleaned
}

export class RingBuffer<T> {
  private buf: Array<T | undefined>
  private head = 0
  private count = 0

  constructor(private readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) throw new Error("RingBuffer capacity must be a positive integer")
    this.buf = new Array<T | undefined>(capacity).fill(undefined)
  }

  push(item: T): void {
    this.buf[this.head] = item
    this.head = (this.head + 1) % this.capacity
    if (this.count < this.capacity) this.count += 1
  }

  size(): number {
    return this.count
  }

  getAll(): T[] {
    const out: T[] = []
    const start = (this.head - this.count + this.capacity) % this.capacity
    for (let i = 0; i < this.count; i++) {
      const item = this.buf[(start + i) % this.capacity]
      if (item !== undefined) out.push(item)
    }
    return out
  }

  clear(): void {
    this.buf.fill(undefined)
    this.head = 0
    this.count = 0
  }
}

export function normalizeOptions(raw: unknown, discovered: readonly ModelRef[] = []): NormalizedFreeOptions {
  const options = raw === undefined || raw === null ? {} : raw
  if (typeof options !== "object" || Array.isArray(options)) throw new Error("options must be an object")
  const opts = options as Record<string, unknown>
  const allowed = new Set(["agent", "extraAgents", "models", "errors", "retryDelayMs", "registerAgent", "cooldownMs", "refreshIntervalMs", "persistHealth", "log"])
  for (const key of Object.keys(opts)) if (!allowed.has(key)) throw new Error(`unknown option ${JSON.stringify(key)}`)
  const agent = opts.agent === undefined ? FREE_AGENT : opts.agent
  if (typeof agent !== "string" || !agent || /\s/.test(agent)) throw new Error("agent must be a non-empty agent id")
  const extraAgents = opts.extraAgents === undefined ? [] : opts.extraAgents
  if (!Array.isArray(extraAgents) || extraAgents.some((a) => typeof a !== "string" || !a || /\s/.test(a))) {
    throw new Error("extraAgents must be an array of non-empty agent ids")
  }
  const routeAgents = [...new Set([agent, ...(extraAgents as string[])])]
  if (opts.registerAgent !== undefined && typeof opts.registerAgent !== "boolean") throw new Error("registerAgent must be a boolean")
  if (opts.persistHealth !== undefined && typeof opts.persistHealth !== "boolean") throw new Error("persistHealth must be a boolean")
  const retryDelayMs = opts.retryDelayMs === undefined ? 100 : opts.retryDelayMs
  if (typeof retryDelayMs !== "number" || !Number.isFinite(retryDelayMs) || retryDelayMs < 0) throw new Error("retryDelayMs must be a non-negative number")
  const cooldownMs = opts.cooldownMs === undefined ? 300000 : opts.cooldownMs
  if (!isNonNegativeNumber(cooldownMs)) throw new Error("cooldownMs must be a non-negative number")
  const refreshIntervalMs = opts.refreshIntervalMs === undefined ? 300000 : opts.refreshIntervalMs
  if (!isNonNegativeNumber(refreshIntervalMs)) throw new Error("refreshIntervalMs must be a non-negative number")
  const explicitModels = opts.models !== undefined
  let models: ModelRef[]
  if (explicitModels) {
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
    routeAgents,
    models,
    byProvider,
    errors,
    retryDelayMs,
    registerAgent: opts.registerAgent !== false,
    cooldownMs,
    refreshIntervalMs,
    explicitModels,
    persistHealth: opts.persistHealth === true,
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
  agent?: {
    transform(callback: (editor: { get(id: string): AgentInfoLike | undefined; update(id: string, update: (agent: AgentInfoLike) => void): void }) => void): Promise<RegistrationLike>
    /** Re-runs agent transforms so a changed picker model is visible immediately. */
    reload?: () => Promise<void>
  }
  session: {
    hook(name: string, callback: (event: any) => any, options?: any): Promise<RegistrationLike>
  }
  event?: {
    subscribe(options: { types: string[]; signal: AbortSignal }): AsyncIterable<{ type: string; data?: { sessionID?: string } }>
  }
  storage?: StorageLike
}

function sameRef(a: ModelRef | undefined, b: ModelRef | undefined): boolean {
  return formatModel(a) === formatModel(b)
}

export function formatStatus(status: FreeStatus): string {
  const lines = [
    `free-models agent=${status.agent} models=${status.total} healthy=${status.healthy} cooling=${status.cooling} explicitModels=${status.explicitModels} refreshIntervalMs=${status.refreshIntervalMs} cooldownMs=${status.cooldownMs} lastRefreshAt=${status.lastRefreshAt ?? "never"}${status.lastRefreshAgeMs !== undefined ? ` lastRefreshAgeMs=${status.lastRefreshAgeMs}` : ""}${status.lastRefreshError ? ` lastRefreshError=${status.lastRefreshError}` : ""}`,
  ]
  for (const m of status.models) {
    const parts = [`model=${m.ref} status=${m.cooling ? "cooling" : "ready"} failures=${m.failures} successes=${m.successes} consecutiveFailures=${m.consecutiveFailures}`]
    if (m.cooling && m.cooldownUntil !== undefined) parts.push(`cooldownUntil=${new Date(m.cooldownUntil).toISOString()}`, `cooldownRemainingMs=${m.cooldownRemainingMs ?? 0}`)
    if (m.lastError) parts.push(`lastError=${m.lastError}`)
    lines.push(parts.join(" "))
  }
  if (status.providers.length > 0) {
    lines.push(`providers ${status.providers.map((p) => `${p.providerID}=${p.ids.length}`).join(" ")}`)
  }
  lines.push(`routeAgents=${status.routeAgents.join(",")} agentRegistered=${status.agentRegistered}`)
  if (status.rotation) {
    lines.push(`rotation provider=${status.rotation.providerID} current=${status.rotation.currentId} tried=${status.rotation.tried}`)
  } else {
    lines.push("rotation none")
  }
  if (status.telemetry) {
    const kinds = status.telemetry.recent.slice(-5).map((event) => event.kind).join(",") || "none"
    const counts = Object.entries(status.telemetry.summary).map(([kind, count]) => `${kind}:${count}`).join(",") || "none"
    lines.push(`telemetry capacity=${status.telemetry.capacity} size=${status.telemetry.size} recentKinds=${kinds} counts=${counts}`)
  }
  return lines.join("\n")
}

export function formatRefreshResult(result: RefreshResult): string {
  const lines = [
    `free-models refresh ok=${result.ok}${result.reason ? ` reason=${result.reason}` : ""} total=${result.total} added=${result.added.length} removed=${result.removed.length} lastRefreshAt=${result.lastRefreshAt ?? "never"}`,
  ]
  if (result.added.length > 0) lines.push(`added=${result.added.join(",")}`)
  if (result.removed.length > 0) lines.push(`removed=${result.removed.join(",")}`)
  return lines.join("\n")
}

export function createFreeRotator(ctx: ContextLike, rawOptions: unknown, discovered: readonly ModelRef[] = [], deps: RotatorDeps = {}) {
  const config = normalizeOptions(rawOptions, discovered)
  const log = (rawOptions as FreeOptions | undefined)?.log ?? ((message: string) => console.error(message))
  const now = deps.now ?? (() => Date.now())
  const schedule = deps.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms))
  const unschedule = deps.clearInterval ?? ((handle: any) => clearInterval(handle))
  const states = new Map<string, RotationState>()
  const health = new Map<string, ModelHealth>()
  let lastRefreshAt: number | undefined
  let lastRefreshError: string | undefined
  let refreshTimer: any
  let disposed = false
  const telemetry = new RingBuffer<TelemetryEvent>(TELEMETRY_CAPACITY)
  const storage = config.persistHealth ? (deps.storage ?? ctx.storage) : undefined
  let storageOK = !!storage && typeof storage.get === "function" && typeof storage.set === "function"
  let lastPicker: ModelRef | undefined
  let refreshing: Promise<RefreshResult> | undefined

  /** Durable health contains only per-model counters and cooldown deadlines; never session ids, prompts or reasons beyond a type code. */
  async function loadHealth(): Promise<void> {
    if (!storageOK || !storage) return
    try {
      const raw = (await storage.get(HEALTH_STORAGE_KEY)) as { version?: unknown; models?: unknown } | undefined
      if (!raw || typeof raw !== "object" || raw.version !== HEALTH_STORAGE_VERSION || !raw.models || typeof raw.models !== "object") return
      const t = now()
      for (const model of config.models) {
        const entry = (raw.models as Record<string, unknown>)[healthKey(model.providerID, model.id)]
        if (!entry || typeof entry !== "object") continue
        const e = entry as Record<string, unknown>
        if (!isNonNegativeNumber(e.failures) || !isNonNegativeNumber(e.successes) || !isNonNegativeNumber(e.consecutiveFailures) || !isNonNegativeNumber(e.cooldownUntil)) continue
        const h = healthFor(model.providerID, model.id)
        h.failures = e.failures
        h.successes = e.successes
        h.consecutiveFailures = e.consecutiveFailures
        // A deadline far in the future means the clock moved; never cool a model longer than one cooldown.
        h.cooldownUntil = e.cooldownUntil > t ? Math.min(e.cooldownUntil, t + config.cooldownMs) : 0
        const lastError = sanitizeReason(e.lastError, 60)
        if (lastError) h.lastError = lastError
      }
    } catch {
      storageOK = false
      log("[free-models] durable health unavailable reason=storage_read_error")
    }
  }

  async function saveHealth(): Promise<void> {
    if (!storageOK || !storage || !config.persistHealth) return
    const models: Record<string, unknown> = {}
    for (const model of config.models) {
      const h = health.get(healthKey(model.providerID, model.id))
      if (!h || (h.failures === 0 && h.successes === 0)) continue
      models[healthKey(model.providerID, model.id)] = {
        failures: h.failures,
        successes: h.successes,
        consecutiveFailures: h.consecutiveFailures,
        cooldownUntil: h.cooldownUntil,
        ...(h.lastError ? { lastError: h.lastError } : {}),
      }
    }
    try {
      await storage.set(HEALTH_STORAGE_KEY, { version: HEALTH_STORAGE_VERSION, savedAt: now(), models })
    } catch {
      storageOK = false
      log("[free-models] durable health unavailable reason=storage_write_error")
    }
  }

  function persistHealth(): void {
    if (storageOK) void saveHealth()
  }

  function recordEvent(event: Omit<TelemetryEvent, "timestamp"> & { timestamp?: number }): void {
    const sanitized: TelemetryEvent = {
      timestamp: event.timestamp ?? now(),
      kind: event.kind,
    }
    if (event.agent) sanitized.agent = event.agent
    if (event.from) sanitized.from = event.from
    if (event.to) sanitized.to = event.to
    const reason = sanitizeReason(event.reason)
    if (reason) sanitized.reason = reason
    if (event.provider) sanitized.provider = event.provider
    if (typeof event.attempt === "number" && Number.isFinite(event.attempt)) sanitized.attempt = event.attempt
    if (typeof event.triedCount === "number" && Number.isFinite(event.triedCount)) sanitized.triedCount = event.triedCount
    if (event.sessionID) sanitized.sessionID = event.sessionID
    telemetry.push(sanitized)
  }

  function healthKey(providerID: string, id: string): string {
    return `${providerID}/${id}`
  }

  function healthFor(providerID: string, id: string): ModelHealth {
    const key = healthKey(providerID, id)
    let h = health.get(key)
    if (!h) {
      h = { failures: 0, successes: 0, consecutiveFailures: 0, cooldownUntil: 0 }
      health.set(key, h)
    }
    return h
  }

  function isCooling(providerID: string, id: string): boolean {
    const h = health.get(healthKey(providerID, id))
    return !!h && h.cooldownUntil > now()
  }

  function markFailure(providerID: string, id: string, errorType: string): void {
    const h = healthFor(providerID, id)
    const t = now()
    h.failures += 1
    h.consecutiveFailures += 1
    h.lastError = errorType
    h.lastFailureAt = t
    h.cooldownUntil = config.cooldownMs > 0 ? t + config.cooldownMs : 0
    persistHealth()
  }

  function markSuccess(providerID: string, id: string): void {
    const h = healthFor(providerID, id)
    h.successes += 1
    h.consecutiveFailures = 0
    h.cooldownUntil = 0
    h.lastSuccessAt = now()
    persistHealth()
  }

  /** The model the `free` agent's picker shows: the first model that is not cooling, else the first model. */
  function pickerModel(): ModelRef | undefined {
    return config.models.find((model) => !isCooling(model.providerID, model.id)) ?? config.models[0]
  }

  function idsFor(providerID: string | undefined): string[] {
    if (!providerID) return []
    return config.byProvider.get(providerID) ?? []
  }

  function pickStart(providerID: string, ids: string[], selectedId?: string): string {
    if (selectedId && ids.includes(selectedId) && !isCooling(providerID, selectedId)) return selectedId
    const healthy = ids.find((id) => !isCooling(providerID, id))
    if (healthy) return healthy
    if (selectedId && ids.includes(selectedId)) return selectedId
    return ids[0]
  }

  function ensureState(sessionID: string, providerID: string, selectedId?: string): RotationState | undefined {
    const ids = idsFor(providerID)
    if (ids.length === 0) return undefined
    let st = states.get(sessionID)
    if (!st || st.providerID !== providerID) {
      const start = pickStart(providerID, ids, selectedId)
      st = { providerID, currentId: start, tried: new Set() }
      states.set(sessionID, st)
    } else if (!ids.includes(st.currentId)) {
      st.currentId = pickStart(providerID, ids, selectedId)
    } else if (isCooling(providerID, st.currentId)) {
      st.currentId = pickStart(providerID, ids, st.currentId)
    }
    return st
  }

  function resolveModel(event: { sessionID?: string; agent?: string; kind?: string; model?: ModelRef }): void {
    // A plugin bug must never fail the user's request: on any error the request is left untouched.
    try {
      resolveModelInner(event)
    } catch {
      log("[free-models] model.resolve hook error; request left unchanged")
    }
  }

  function resolveModelInner(event: { sessionID?: string; agent?: string; kind?: string; model?: ModelRef }): void {
    if (!event || typeof event.agent !== "string" || !config.routeAgents.includes(event.agent)) return
    const sid = event.sessionID
    const model = event.model
    if (!sid || !model || typeof model.providerID !== "string") return
    const st = ensureState(sid, model.providerID, model.id)
    if (!st) return
    const next: ModelRef = { providerID: st.providerID, id: st.currentId }
    const variant = normVariant(model.variant)
    if (variant && st.currentId === model.id) next.variant = variant
    event.model = next
  }

  function retry(event: { sessionID?: string; agent?: string; model?: ModelRef; error?: unknown; attempt?: number; decision?: { retry?: boolean; delay?: number } }): void {
    // On any error the retry decision is left exactly as the host set it.
    try {
      retryInner(event)
    } catch {
      log("[free-models] retry hook error; decision left unchanged")
    }
  }

  function retryInner(event: { sessionID?: string; agent?: string; model?: ModelRef; error?: unknown; attempt?: number; decision?: { retry?: boolean; delay?: number } }): void {
    if (!event || typeof event.agent !== "string" || !config.routeAgents.includes(event.agent)) return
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
    const reason = String((event.error as { type?: unknown })?.type ?? "error")
    markFailure(model.providerID, failedId, reason)
    recordEvent({
      kind: "rotate-attempt",
      agent: event.agent,
      from: failedId,
      reason,
      provider: model.providerID,
      attempt: event.attempt,
      triedCount: st.tried.size,
      sessionID: sid,
    })
    const startIndex = Math.max(0, ids.indexOf(failedId))
    let nextHealthy: string | undefined
    let nextAny: string | undefined
    for (let step = 1; step <= ids.length; step++) {
      const candidate = ids[(startIndex + step) % ids.length]
      if (st.tried.has(candidate)) continue
      if (!nextAny) nextAny = candidate
      if (isCooling(model.providerID, candidate)) {
        recordEvent({
          kind: "cooldown-skip",
          agent: event.agent,
          from: failedId,
          to: candidate,
          reason: "cooling",
          provider: model.providerID,
          attempt: event.attempt,
          triedCount: st.tried.size,
          sessionID: sid,
        })
        continue
      }
      if (!nextHealthy) {
        nextHealthy = candidate
        break
      }
    }
    // Readmit an already-tried model once its cooldown has expired; this keeps long turns with
    // spaced transient failures from giving up while healthy models exist.
    if (!nextHealthy) {
      const t = now()
      for (let step = 1; step <= ids.length; step++) {
        const candidate = ids[(startIndex + step) % ids.length]
        if (candidate === failedId || !st.tried.has(candidate)) continue
        const h = health.get(healthKey(model.providerID, candidate))
        // Only a real cooldown that has expired readmits a tried model; with cooldownMs 0 all models
        // stay tried and rotation still ends cleanly instead of ping-ponging.
        if (h && h.cooldownUntil > 0 && t >= h.cooldownUntil) {
          nextHealthy = candidate
          break
        }
      }
    }
    const next = nextHealthy ?? nextAny
    if (!next) {
      if (event.decision) event.decision = { retry: false }
      recordEvent({
        kind: "exhausted",
        agent: event.agent,
        from: failedId,
        reason,
        provider: model.providerID,
        attempt: event.attempt,
        triedCount: st.tried.size,
        sessionID: sid,
      })
      log(`[free-models] exhausted agent=${event.agent} tried=${st.tried.size} reason=${reason}`)
      return
    }
    st.currentId = next
    if (event.decision) event.decision = { retry: true, delay: config.retryDelayMs }
    recordEvent({
      kind: "rotate-success",
      agent: event.agent,
      from: failedId,
      to: next,
      reason,
      provider: model.providerID,
      attempt: event.attempt,
      triedCount: st.tried.size,
      sessionID: sid,
    })
    log(`[free-models] rotating agent=${event.agent} ${failedId} -> ${next} reason=${reason}`)
  }

  function applyCatalog(models: readonly ModelRef[]): RefreshResult {
    const next: ModelRef[] = []
    const seen = new Set<string>()
    for (let i = 0; i < models.length; i++) {
      let parsed: ModelRef
      try {
        parsed = parseModelRef(models[i], `catalog[${i}]`)
      } catch (cause) {
        throw new MalformedCatalogError(i, cause)
      }
      // Deduplicate by provider/id so rotation ids and status rows stay aligned even when variants differ.
      const key = `${parsed.providerID}/${parsed.id}`
      if (seen.has(key)) continue
      seen.add(key)
      next.push(parsed)
    }
    const oldRefs = config.models.map(formatModel)
    const oldSet = new Set(oldRefs)
    const newSet = new Set(next.map(formatModel))
    const added = next.map(formatModel).filter((ref) => !oldSet.has(ref))
    const removed = oldRefs.filter((ref) => !newSet.has(ref))
    config.models = next
    config.byProvider.clear()
    for (const model of next) {
      const list = config.byProvider.get(model.providerID) ?? []
      if (!list.includes(model.id)) list.push(model.id)
      config.byProvider.set(model.providerID, list)
    }
    for (const [sid, st] of [...states.entries()]) {
      const ids = idsFor(st.providerID)
      if (ids.length === 0) {
        states.delete(sid)
        continue
      }
      st.tried = new Set([...st.tried].filter((id) => ids.includes(id)))
      if (!ids.includes(st.currentId) || isCooling(st.providerID, st.currentId)) {
        st.currentId = pickStart(st.providerID, ids, st.currentId)
      }
    }
    lastRefreshAt = now()
    lastRefreshError = undefined
    // The agent transform reads the picker model when it runs; make the change visible now when the host supports it.
    const picker = pickerModel()
    const pickerChanged = !sameRef(picker, lastPicker)
    lastPicker = picker
    if (pickerChanged && agentRegistered && typeof ctx.agent?.reload === "function") {
      try {
        void Promise.resolve(ctx.agent.reload!()).catch(() => {})
      } catch {}
    }
    if (added.length > 0 || removed.length > 0) {
      log(`[free-models] catalog refreshed total=${config.models.length} added=${added.length} removed=${removed.length}`)
    }
    const result: RefreshResult = { ok: true, total: config.models.length, added, removed, models: config.models.map(formatModel), lastRefreshAt }
    recordEvent({
      kind: "catalog-refresh",
      reason: added.length > 0 || removed.length > 0 ? "updated" : "unchanged",
      triedCount: config.models.length,
    })
    return result
  }

  function failRefresh(reason: "disposed" | "explicit_models" | "no_catalog_source" | "empty_catalog" | "malformed_catalog" | "catalog_error", currentRefs: string[]): RefreshResult {
    if (reason !== "disposed" && reason !== "explicit_models" && reason !== "no_catalog_source") {
      lastRefreshError = reason
      recordEvent({ kind: "catalog-refresh", reason, triedCount: config.models.length })
      log(`[free-models] catalog refresh failed reason=${reason}; keeping previous models`)
    }
    return { ok: false, reason, total: config.models.length, added: [], removed: [], models: currentRefs, lastRefreshAt }
  }

  async function doRefresh(): Promise<RefreshResult> {
    const currentRefs = config.models.map(formatModel)
    if (disposed) return failRefresh("disposed", currentRefs)
    if (config.explicitModels) return failRefresh("explicit_models", currentRefs)
    if (!deps.refreshCatalog) return failRefresh("no_catalog_source", currentRefs)
    try {
      const models = await deps.refreshCatalog()
      if (disposed) return failRefresh("disposed", currentRefs)
      // Fail closed: an empty or non-array result never empties the rotation groups.
      if (!Array.isArray(models) || models.length === 0) return failRefresh("empty_catalog", currentRefs)
      const result = applyCatalog(models)
      await ensureAgent()
      return result
    } catch (error) {
      if (error instanceof MalformedCatalogError) return failRefresh("malformed_catalog", currentRefs)
      return failRefresh("catalog_error", currentRefs)
    }
  }

  /** Concurrent calls (timer plus tool) share one catalog read; each returns the same result. */
  function refreshNow(): Promise<RefreshResult> {
    if (!refreshing) {
      refreshing = doRefresh().finally(() => {
        refreshing = undefined
      })
    }
    return refreshing
  }

  function getStatus(sessionID?: string): FreeStatus {
    const t = now()
    const models: ModelStatus[] = config.models.map((model) => {
      const h = health.get(healthKey(model.providerID, model.id))
      const cooling = !!h && h.cooldownUntil > t
      const item: ModelStatus = {
        ref: formatModel(model),
        providerID: model.providerID,
        id: model.id,
        cooling,
        failures: h?.failures ?? 0,
        successes: h?.successes ?? 0,
        consecutiveFailures: h?.consecutiveFailures ?? 0,
        lastError: h?.lastError,
        lastFailureAt: h?.lastFailureAt,
        lastSuccessAt: h?.lastSuccessAt,
      }
      if (cooling && h) {
        item.cooldownUntil = h.cooldownUntil
        item.cooldownRemainingMs = Math.max(0, h.cooldownUntil - t)
      }
      return item
    })
    const st = sessionID ? states.get(sessionID) : undefined
    const providers: Array<{ providerID: string; ids: string[] }> = []
    for (const [providerID, ids] of config.byProvider) providers.push({ providerID, ids })
    return {
      agent: config.agent,
      explicitModels: config.explicitModels,
      total: models.length,
      healthy: models.length - models.filter((m) => m.cooling).length,
      cooling: models.filter((m) => m.cooling).length,
      models,
      providers,
      routeAgents: [...config.routeAgents],
      agentRegistered,
      refreshIntervalMs: config.refreshIntervalMs,
      cooldownMs: config.cooldownMs,
      lastRefreshAt,
      lastRefreshAgeMs: lastRefreshAt === undefined ? undefined : Math.max(0, t - lastRefreshAt),
      lastRefreshError,
      rotation: st ? { providerID: st.providerID, currentId: st.currentId, tried: st.tried.size } : undefined,
      telemetry: {
        capacity: TELEMETRY_CAPACITY,
        size: telemetry.size(),
        recent: telemetry.getAll(),
        summary: summarizeTelemetry(telemetry.getAll()),
      },
    }
  }

  function getTelemetry(sessionID?: string): TelemetryEvent[] {
    const events = telemetry.getAll()
    return sessionID ? events.filter((event) => event.sessionID === sessionID) : events
  }

  const registrations: RegistrationLike[] = []
  let agentRegistered = false

  async function ensureAgent(): Promise<void> {
    if (agentRegistered || disposed || !config.registerAgent || !ctx.agent) return
    if (config.models.length === 0) return
    agentRegistered = true
    lastPicker = pickerModel()
    try {
      // OpenCode re-runs agent transforms whenever agents are computed, so the picker model is read at
      // run time (not captured here) and follows catalog changes. An agent defined outside this plugin is left untouched.
      const reg = await ctx.agent.transform((editor) => {
        if (editor.get(config.agent)) return
        const picker = pickerModel()
        if (!picker) return
        editor.update(config.agent, (agent) => {
          agent.name = "Free"
          agent.description = "Free-model agent: rotates across free OpenCode models until one works"
          agent.mode = "all"
          agent.model = { providerID: picker.providerID, id: picker.id }
        })
      })
      registrations.push(reg)
    } catch {
      agentRegistered = false
      log("[free-models] free agent registration failed")
    }
  }

  async function setup(): Promise<() => Promise<void>> {
    await loadHealth()
    await ensureAgent()
    if (!config.models[0]) log("[free-models] no free models available; hooks installed without targets")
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
              if (!st) continue
              if (event.type === "session.execution.succeeded") markSuccess(st.providerID, st.currentId)
              st.tried.clear()
            }
          }
        } catch {
          if (!controller.signal.aborted) log("[free-models] event stream ended reason=stream_error")
        }
      })()
    }
    if (!config.explicitModels && deps.refreshCatalog && config.refreshIntervalMs > 0) {
      refreshTimer = schedule(() => {
        if (disposed) return
        void refreshNow()
      }, config.refreshIntervalMs)
      if (refreshTimer && typeof refreshTimer.unref === "function") refreshTimer.unref()
    }
    return async () => {
      if (disposed) return
      disposed = true
      recordEvent({ kind: "unload", reason: "dispose" })
      controller.abort()
      if (refreshTimer !== undefined) {
        try { unschedule(refreshTimer) } catch {}
        refreshTimer = undefined
      }
      for (const reg of registrations) {
        try { await reg.dispose?.() } catch {}
      }
      await saveHealth()
    }
  }

  return { config, setup, resolveModel, retry, states, health, log, applyCatalog, refreshNow, getStatus, getTelemetry, loadHealth, saveHealth }
}

export async function attachFreeModels(ctx: ContextLike, rawOptions: unknown, discovered: readonly ModelRef[], deps: RotatorDeps = {}): Promise<() => Promise<void>> {
  const rotator = createFreeRotator(ctx, rawOptions, discovered, deps)
  return rotator.setup()
}
