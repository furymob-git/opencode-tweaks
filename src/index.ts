import { Plugin } from "@opencode/plugin"
import type { IdentityModel } from "./auto/bench/identity"
import { ALL_SOURCES, startAutoBench } from "./auto/bench/service"
import { budgetDecision, estimateTaskCost } from "./auto/budget"
import { calibrate } from "./auto/calibration-service"
import { worktreeCommitter } from "./auto/commit"
import { buildLadder } from "./auto/escalation"
import { evaluate } from "./auto/evaluate-service"
import { processRunner } from "./auto/git-merge"
import { archiveAutoChild } from "./auto/history-sync"
import { integrateTool } from "./auto/integrate"
import {
  type AutoModel,
  isFreeModel,
  modelPrice,
  rankModelScores,
  rankModels,
  variantAt,
  variantFor,
} from "./auto/models"
import { createPlanStore, planTool } from "./auto/plan-tool"
import { applyPolicy, bestOfNCount, defaultPolicy, wantWorktree } from "./auto/policy"
import { startAutoPruning } from "./auto/prune"
import { AUTO_AGENTS, allowedModels, type RoutingFor, startAutoAgents } from "./auto/roles"
import { CONTEXT_CENTER, desiredEffort, weightsFromList } from "./auto/scoring"
import { delegateTool, startAutoTools } from "./auto/tools"
import { startAutoTrace } from "./auto/trace"
import type { PortableTransfer } from "./portable/format"
import { createPortableStore } from "./portable/store"
import { createPasswordVault } from "./portable/vault"
import {
  createFeedbackGate,
  PROGRESS_TOOL_REMINDER,
  type ProgressUpdates,
} from "./progress/feedback"
import { readQuotas } from "./quota/service"
import { Auto, Portable, Progress, Quota } from "./rpc"

export default Plugin.define({
  id: "opencode-tweaks",
  async setup(context) {
    const portable = createPortableStore(context.location.directory)
    const vault = createPasswordVault()
    const feedback = createFeedbackGate()
    let autoPolicy = defaultPolicy()
    const autoTrace = startAutoTrace(context.storage, {
      enabled: () => autoPolicy.trace,
      days: () => autoPolicy.traceDays,
      home: process.env.USERPROFILE ?? process.env.HOME,
    })
    void autoTrace.sweep()

    // Public benchmark data, cached locally. Nothing is fetched unless a
    // refresh is asked for and the benchmarks setting is on.
    const autoBench = startAutoBench({ storage: context.storage })
    const identityCatalog = (pool: readonly AutoModel[]): IdentityModel[] =>
      pool.map((model) => ({
        ref: `${model.providerID}/${model.id}`,
        name: model.name,
        ...(model.family ? { family: model.family } : {}),
      }))
    const benchSources = () =>
      new Set(ALL_SOURCES.filter((id) => autoPolicy.benchmarkSources[id] !== false))
    const benchPolicy = () => ({
      enabled: autoPolicy.benchmarks === "auto",
      days: autoPolicy.benchmarkDays,
      sources: benchSources(),
    })
    const routingFor: RoutingFor = (pool) => ({
      ...(autoPolicy.benchmarks === "auto"
        ? { profiles: autoBench.routing(identityCatalog(pool), benchSources()) }
        : {}),
      speed: autoPolicy.modelSpeed,
      weights: weightsFromList(autoPolicy.routingWeights),
      variantRouting: autoPolicy.variantRouting,
    })

    const autoAgents = startAutoAgents(context)
    const autoPlans = createPlanStore()

    // Lazy refresh: benchmarks are fetched only when a source is missing or
    // past its cache window, in the background, so a turn never waits for the
    // network. One refresh at a time; the next configure retries a failure.
    let benchRefresh: Promise<void> | undefined
    function refreshBenchmarks(): Promise<void> {
      if (benchRefresh) return benchRefresh
      const started = Date.now()

      benchRefresh = (async () => {
        try {
          const report = await autoBench.refresh({
            catalog: identityCatalog(autoAgents.models()),
            policy: benchPolicy(),
          })
          // New profiles can change every role's model.
          await autoAgents.apply(autoPolicy, routingFor)
          autoTrace.span({
            turn: "auto",
            id: `benchmarks-auto-${started}`,
            name: "auto.benchmarks",
            kind: "model",
            status: "ok",
            durationMs: Date.now() - started,
            attributes: {
              "auto.profiles": report.profiles,
              "auto.coverage": report.coverage,
              "auto.sources": report.sources.filter((source) => source.ok).length,
              "auto.auto": true,
            },
          })
        } catch {
          // Offline or a broken source: the cached profiles stay in use.
        }
      })().finally(() => {
        benchRefresh = undefined
      })

      return benchRefresh
    }

    // The quota is a provider call, so one read serves every delegation for a
    // minute. A missing quota simply leaves the daily cap in charge.
    let quotaCache: { at: number; remaining?: number } = { at: 0 }
    async function quotaHeadroom(): Promise<number | undefined> {
      if (Date.now() - quotaCache.at < 60_000) return quotaCache.remaining

      try {
        const snapshots = await readQuotas(context, undefined, AbortSignal.timeout(5000))
        const values = snapshots.flatMap((snapshot) =>
          snapshot.windows.map((window) => window.percentRemaining),
        )
        quotaCache = {
          at: Date.now(),
          remaining: values.length > 0 ? Math.min(...values) : undefined,
        }
      } catch {
        quotaCache = { at: Date.now(), remaining: undefined }
      }

      return quotaCache.remaining
    }

    // Writers in flight: worktree isolation only matters when they overlap.
    const activeWriters = { value: 0 }
    const autoTools = startAutoTools(context, [
      planTool(context, autoPlans),
      delegateTool(context, {
        agentFor: (role) => `auto-${role}`,
        modelFor: (role, effort) => {
          const model = autoAgents.team().get(`auto-${role}`)
          if (!model) return undefined
          const definition = AUTO_AGENTS.find((entry) => entry.id === `auto-${role}`)
          const variant =
            effort !== undefined
              ? variantAt(model, effort, autoPolicy.variantRouting)
              : definition
                ? variantFor(model, definition.need, autoPolicy.variantRouting)
                : undefined
          return {
            providerID: model.providerID,
            id: model.id,
            ...(variant ? { variant } : {}),
          }
        },
        effortFor: (role) => {
          const definition = AUTO_AGENTS.find((entry) => entry.id === `auto-${role}`)
          return desiredEffort(definition?.need.skills)
        },
        variantFor: (model, effort) => {
          const found = autoAgents
            .models()
            .find((entry) => entry.providerID === model.providerID && entry.id === model.id)
          return found ? variantAt(found, effort, autoPolicy.variantRouting) : undefined
        },
        worktreeFor: (role, parallel) => wantWorktree(autoPolicy.worktrees, role, parallel),
        activeWriters,
        commit: worktreeCommitter(processRunner()),
        ladderFor: (role) => {
          const definition = AUTO_AGENTS.find((entry) => entry.id === `auto-${role}`)
          if (!definition) return []
          const pool = autoAgents.models()
          const routing = routingFor(pool)
          const ranked = rankModels(pool, definition.need, {
            profile: autoPolicy.profile,
            allowed: allowedModels(pool, autoPolicy).map(
              (model) => `${model.providerID}/${model.id}`,
            ),
            ...(routing ? { scoring: routing } : {}),
          })
          // Weakest first: the router's order is best first, so reverse it by
          // giving the top model the highest quality.
          return buildLadder(
            ranked.map((model, index) => ({
              model: `${model.providerID}/${model.id}`,
              quality: ranked.length - index,
              cost: estimateTaskCost(model, { files: 0 }),
            })),
          )
        },
        maxEscalations: 2,
        candidatesFor: (role) => bestOfNCount(autoPolicy.bestOfN, autoPolicy.profile, role),
        reviewFor: (role) => role === "worker" && autoPolicy.repairs > 0,
        repairs: autoPolicy.repairs,
        trace: (span) => autoTrace.span(span),
        budget: async () =>
          budgetDecision({
            spentToday: autoPolicy.spentToday,
            quotaRemaining: await quotaHeadroom(),
          }),
        estimateFor: (role, files) =>
          estimateTaskCost(autoAgents.team().get(`auto-${role}`), { files }),
      }),
      integrateTool(context, { trace: (span) => autoTrace.span(span) }),
    ])

    // Large tool outputs of Auto sessions are trimmed; every other session
    // keeps its full output.
    const autoPruning = await startAutoPruning(context, {
      enabled: () => autoPolicy.pruning,
      maxTokens: () => autoPolicy.toolOutputTokens,
    })

    // A finished subagent of an Auto turn leaves the history; the root and
    // every other session stay exactly where they are.
    const autoHistory = context.session
      ? await context.session
          .hook("experimental.idle", async ({ sessionID }) => {
            if (autoPolicy.subagentHistory !== "archive") return
            await archiveAutoChild(context, sessionID).catch(() => {})
          })
          .catch(() => undefined)
      : undefined

    const auto = await context.rpc.register(Auto, {
      configure: async (input) => {
        const started = Date.now()
        autoPolicy = applyPolicy(autoPolicy, input)
        if (autoPolicy.benchmarks === "auto") await autoBench.load()
        await autoAgents.apply(autoPolicy, routingFor)
        if (autoPolicy.benchmarks === "auto" && autoBench.stale(benchPolicy())) {
          void refreshBenchmarks()
        }
        await autoTools.apply(autoPolicy.enabled)
        autoTrace.span({
          turn: "auto",
          id: `configure-${started}`,
          name: "auto.configure",
          kind: "agent",
          status: "ok",
          durationMs: Date.now() - started,
          attributes: {
            "auto.enabled": autoPolicy.enabled,
            "auto.profile": autoPolicy.profile,
            "auto.agents": autoAgents.team().size,
          },
          input: JSON.stringify(input),
        })
        return { ok: true }
      },
      trace: async (input) => {
        const { turn } = input as { turn?: string }
        await autoTrace.flush()
        return (await autoTrace.read(turn)) ?? { turn: "", content: "" }
      },
      calibrate: async (input) => {
        const { models, tasks } = input as { models?: number; tasks?: number }
        const started = Date.now()
        const report = await calibrate(context, { models, tasks })
        autoTrace.span({
          turn: "auto",
          id: `calibrate-${started}`,
          name: "auto.calibrate",
          kind: "model",
          status: "ok",
          durationMs: Date.now() - started,
          attributes: { "auto.models": report.entries.length, "auto.calls": report.calls },
          output: JSON.stringify(report.entries),
        })
        return report
      },
      evaluate: async (input) => {
        const { cases, timeoutMs, agent } = input as {
          cases?: number
          timeoutMs?: number
          agent?: string
        }
        const started = Date.now()
        const report = await evaluate(context, { cases, timeoutMs, agent })
        autoTrace.span({
          turn: "auto",
          id: `evaluate-${started}`,
          name: "auto.evaluate",
          kind: "model",
          status: report.passed === report.total ? "ok" : "error",
          durationMs: Date.now() - started,
          attributes: {
            "auto.model": report.model,
            "auto.passed": report.passed,
            "auto.total": report.total,
            "auto.cost": report.cost,
          },
          output: JSON.stringify(
            report.results.map((result) => ({ id: result.id, passed: result.passed })),
          ),
        })
        return report
      },
      ranking: async (input) => {
        const { role } = input as { role?: string }
        const definition = AUTO_AGENTS.find((entry) => entry.id === role)
        if (!definition) return { role: role ?? "", title: "", entries: [] }

        const pool = autoAgents.models()
        const routing = routingFor(pool)
        const scores = rankModelScores(pool, definition.need, {
          profile: autoPolicy.profile,
          allowed: allowedModels(pool, autoPolicy).map(
            (model) => `${model.providerID}/${model.id}`,
          ),
          ...(routing ? { scoring: routing } : {}),
        })
        const teamModel = autoAgents.team().get(definition.id)
        const effort = desiredEffort(definition.need.skills)

        return {
          role: definition.id,
          title: definition.title,
          profile: autoPolicy.profile,
          contextTarget: definition.need.contextTarget ?? CONTEXT_CENTER,
          variantRouting: autoPolicy.variantRouting,
          entries: scores.slice(0, 80).map((entry) => {
            const price = modelPrice(entry.model, 0)
            return {
              model: `${entry.model.providerID}/${entry.model.id}`,
              name: entry.model.name,
              provider: entry.model.providerID,
              total: Number(entry.total.toFixed(3)),
              parts: Object.fromEntries(
                Object.entries(entry.parts).map(([factor, value]) => [
                  factor,
                  Number(value.toFixed(3)),
                ]),
              ),
              context: entry.model.context,
              price: price ? price.input + price.output : 0,
              free: isFreeModel(entry.model),
              reasoning: entry.model.reasoning,
              variants: entry.model.variants.length,
              speed: autoPolicy.modelSpeed[`${entry.model.providerID}/${entry.model.id}`] ?? 0,
              variant: variantFor(entry.model, definition.need, autoPolicy.variantRouting) ?? "",
              variantList: [...entry.model.variants],
              effort,
              chosen:
                teamModel !== undefined &&
                teamModel.providerID === entry.model.providerID &&
                teamModel.id === entry.model.id,
              benchmarked:
                routing?.profiles?.has(`${entry.model.providerID}/${entry.model.id}`) ?? false,
            }
          }),
        }
      },
      benchmarks: async (input) => {
        const { refresh } = input as { refresh?: boolean }
        const started = Date.now()
        await autoBench.load()
        const report = await autoBench.refresh({
          force: refresh === true,
          catalog: identityCatalog(autoAgents.models()),
          policy: benchPolicy(),
        })
        // New profiles can change every role's model.
        await autoAgents.apply(autoPolicy, routingFor)
        autoTrace.span({
          turn: "auto",
          id: `benchmarks-${started}`,
          name: "auto.benchmarks",
          kind: "model",
          status: "ok",
          durationMs: Date.now() - started,
          attributes: {
            "auto.profiles": report.profiles,
            "auto.coverage": report.coverage,
            "auto.sources": report.sources.filter((source) => source.ok).length,
          },
        })
        return report
      },
      status: async () => ({
        enabled: autoPolicy.enabled,
        profile: autoPolicy.profile,
        agents: [...autoAgents.team()].map(([role, model]) => ({
          role,
          model: model ? `${model.providerID}/${model.id}` : "",
        })),
      }),
    })

    const quota = await context.rpc.register(Quota, {
      snapshot: async (input, call) => {
        // JSON Schema methods do not infer their input, so the shape is cast here.
        const { providerID } = input as { providerID?: string }
        return { snapshots: await readQuotas(context, providerID, call.signal) }
      },
    })

    const progress = await context.rpc.register(Progress, {
      configure: async (input) => {
        const { estimate, sessionID, updates } = input as {
          estimate?: boolean
          sessionID?: string
          updates?: ProgressUpdates
        }
        feedback.configure(estimate === true, sessionID, updates)
        return { ok: true }
      },
    })

    // The promise context is the only one available to this plugin. Older
    // OpenCode builds may not expose session hooks yet, so the strip degrades
    // to activity mode instead of failing setup.
    const hook = context.session?.hook
    const feedbackHook =
      typeof hook === "function"
        ? await hook("context", (request) => {
            const instruction = feedback.instruction(request.sessionID)
            if (!instruction) return
            // The hook may run more than once for the same request array.
            if (!request.system.some((part) => part.text === instruction))
              request.system.push({ type: "text", text: instruction })
            if (!feedback.toolMode()) return
            // The tool status rule is easy to lose at the point of a tool
            // call, so repeat it in the turn's user message. That message is
            // only on the request, never written to the session.
            const lastUser = request.messages.findLast((message) => message.role === "user")
            const content = lastUser?.content as Array<{ type: string; text?: string }> | undefined
            if (
              content?.some((part) => part.type === "text" && part.text === PROGRESS_TOOL_REMINDER)
            )
              return
            content?.push({ type: "text", text: PROGRESS_TOOL_REMINDER })
          })
        : undefined

    const portableRegistration = await context.rpc.register(Portable, {
      scan: async () => {
        const scan = await portable.scan()
        return {
          directory: scan.directory,
          entries: scan.entries.map((entry) => ({ ...entry })),
        }
      },
      read: async (input) => {
        const { sessionID, password } = input as { sessionID: string; password?: string }
        const result = await portable.read(sessionID, password)
        // The JSON Schema types the transfer generically; the store has
        // already validated the shape it returns.
        return result as never
      },
      verify: async (input) => {
        const { sessionID, password } = input as { sessionID: string; password?: string }
        return { ok: await portable.verify(sessionID, password) }
      },
      write: async (input) => {
        const { data, force, createOnly, expectedUpdatedAt, anonymize, password } = input as {
          data: PortableTransfer
          force?: boolean
          createOnly?: boolean
          expectedUpdatedAt?: number
          anonymize?: boolean
          password?: string
        }
        return portable.write(data, {
          force,
          createOnly,
          expectedUpdatedAt,
          anonymize,
          password,
        })
      },
      rekey: async (input) => {
        const { sessionID, currentPassword, nextPassword, anonymize } = input as {
          sessionID: string
          currentPassword?: string
          nextPassword?: string
          anonymize?: boolean
        }
        return portable.rekey(sessionID, currentPassword, nextPassword, { anonymize })
      },
      remove: async (input) => {
        const { sessionID, expectedUpdatedAt } = input as {
          sessionID: string
          expectedUpdatedAt?: number
        }
        return portable.remove(sessionID, { expectedUpdatedAt })
      },
      recovery: async (input) => {
        const { data } = input as { data: PortableTransfer }
        return portable.recovery(data)
      },
      cleanup: async (input) => {
        const { path } = input as { path: string }
        await portable.cleanup(path)
        return { ok: true }
      },
      vaultAvailable: async () => ({ available: vault.available() }),
      vaultGet: async (input) => {
        const { sessionID } = input as { sessionID: string }
        return { password: await vault.get(sessionID) }
      },
      vaultSet: async (input) => {
        const { sessionID, password } = input as { sessionID: string; password: string }
        return { stored: await vault.set(sessionID, password) }
      },
      vaultRemove: async (input) => {
        const { sessionID } = input as { sessionID: string }
        await vault.remove(sessionID)
        return { removed: true }
      },
    })

    return async () => {
      await feedbackHook?.dispose()
      await progress.dispose()
      await portableRegistration.dispose()
      await auto.dispose()
      await autoHistory?.dispose()
      await autoPruning.dispose()
      await autoTrace.dispose()
      autoBench.dispose()
      await autoTools.dispose()
      await autoAgents.dispose()
      await quota.dispose()
    }
  },
})
