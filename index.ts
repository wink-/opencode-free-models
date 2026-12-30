import { Plugin } from "@opencode/plugin"
import { createFreeRotator, discoverFreeModels, formatRefreshResult, formatStatus } from "./logic.ts"

export default Plugin.define({
  id: "opencode.free-models",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as { models?: unknown }
    const discover = async () => {
      const result = await ctx.model.list({ types: ["chat"] })
      const models = Array.isArray(result) ? result : result?.data
      return discoverFreeModels(models as any)
    }
    let discovered: ReturnType<typeof discoverFreeModels> = []
    if (options.models === undefined) {
      try {
        discovered = await discover()
      } catch {
        console.error("[free-models] model list unavailable reason=model_list_error")
      }
    }
    const rotator = createFreeRotator(ctx as any, ctx.options ?? {}, discovered, {
      refreshCatalog: options.models === undefined ? discover : undefined,
    })
    const cleanups: Array<() => Promise<void>> = [await rotator.setup()]
    if (ctx.tool?.transform) {
      const tools = await ctx.tool.transform((editor) => {
        editor.add({
          name: "free_models_status",
          description: "Show free-model rotation health: healthy vs cooling free models with remaining cooldown, provider groups, routed agents, catalog refresh age/error, this session's rotation and telemetry counts. No session IDs.",
          options: { codemode: true },
          input: {
            type: "object",
            properties: { sessionID: { type: "string", description: "Optional session ID; defaults to the calling session." } },
            additionalProperties: false,
          },
          execute: async (input: any, context: any) => ({
            content: formatStatus(rotator.getStatus(input?.sessionID ?? context?.sessionID)),
          }),
        })
        editor.add({
          name: "free_models_refresh",
          description: "Refresh the free-model catalog from OpenCode's model list now and report added/removed models.",
          options: { codemode: true },
          input: { type: "object", properties: {}, additionalProperties: false },
          execute: async () => {
            const result = await rotator.refreshNow()
            return { content: formatRefreshResult(result) }
          },
        })
        editor.add({
          name: "free_models_events",
          description: "Show recent telemetry events from the ring buffer (rotate-attempt, rotate-success, exhausted, cooldown-skip, catalog-refresh, unload).",
          options: { codemode: true },
          input: {
            type: "object",
            properties: {
              sessionID: { type: "string", description: "Optional session ID filter; omit to show all recent events." },
            },
            additionalProperties: false,
          },
          execute: async (input: any) => {
            const events = rotator.getTelemetry(input?.sessionID)
            return { content: JSON.stringify(events.slice(-50), null, 2) }
          },
        })
      })
      cleanups.push(async () => {
        await tools.dispose?.()
      })
    }
    const opts = (ctx.options ?? {}) as { agent?: string; models?: unknown; persistHealth?: boolean }
    const status = rotator.getStatus()
    console.error(`[free-models] active agent=${opts.agent ?? "free"} models=${status.total} healthy=${status.healthy} cooling=${status.cooling} routeAgents=${status.routeAgents.join(",")} catalog=${options.models === undefined ? "discovered" : "configured"} durableHealth=${opts.persistHealth === true ? "on" : "off"}`)
    return async () => {
      for (const cleanup of cleanups) {
        try { await cleanup() } catch {}
      }
    }
  },
})
