import { Plugin } from "@opencode/plugin"
import { attachFreeModels, discoverFreeModels } from "./logic.ts"

export default Plugin.define({
  id: "opencode.free-models",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as { models?: unknown }
    let discovered: ReturnType<typeof discoverFreeModels> = []
    if (options.models === undefined) {
      try {
        const result = await ctx.model.list({ types: ["chat"] })
        const models = Array.isArray(result) ? result : result?.data
        discovered = discoverFreeModels(models as any)
      } catch {
        console.error("[free-models] model list unavailable reason=model_list_error")
      }
    }
    const cleanup = await attachFreeModels(ctx as any, ctx.options ?? {}, discovered)
    console.error(`[free-models] active agent=${(ctx.options as any)?.agent ?? "free"} models=${options.models === undefined ? discovered.length : "configured"}`)
    return cleanup
  },
})
