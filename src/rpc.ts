import { Rpc } from "@opencode/plugin/rpc"

export type QuotaWindowKey = "5h" | "7d" | "30d"

export interface QuotaWindowSnapshot {
  readonly key: QuotaWindowKey
  readonly percentRemaining: number
  /**
   * The same share without the rounding shown in the panel. Pacing reads it so
   * the daily bar moves with real spending instead of jumping a whole percent
   * at a time. Providers that only publish a whole percent return the same
   * value as `percentRemaining`.
   */
  readonly percentRemainingExact?: number
  readonly resetsAt: string
}

/**
 * One provider's quota. `providerID` is the model catalog ID (`opencode-go`),
 * so the panel can follow the selected model without knowing any provider name.
 */
export interface QuotaSnapshot {
  readonly providerID: string
  readonly provider: string
  readonly capturedAt: number
  readonly windows: readonly QuotaWindowSnapshot[]
  readonly error?: string
}

const windowSchema = {
  type: "object",
  properties: {
    key: { type: "string", enum: ["5h", "7d", "30d"] },
    percentRemaining: { type: "number" },
    percentRemainingExact: { type: "number" },
    resetsAt: { type: "string" },
  },
  required: ["key", "percentRemaining", "resetsAt"],
  additionalProperties: false,
} as const

const snapshotSchema = {
  type: "object",
  properties: {
    providerID: { type: "string" },
    provider: { type: "string" },
    capturedAt: { type: "number" },
    windows: {
      type: "array",
      items: windowSchema,
    },
    error: { type: "string" },
  },
  required: ["providerID", "provider", "capturedAt", "windows"],
  additionalProperties: false,
} as const

export const Quota = Rpc.define({
  id: "opencode-tweaks.quota",
  methods: {
    snapshot: {
      /** A provider ID reads that provider; omitting it reads every source. */
      input: {
        type: "object",
        properties: {
          providerID: { type: "string" },
        },
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          snapshots: {
            type: "array",
            items: snapshotSchema,
          },
        },
        required: ["snapshots"],
        additionalProperties: false,
      } as const,
    },
  },
  events: {},
} as const)

/**
 * The model estimate switch. The TUI owns the setting; the server only needs
 * to know whether to append the fixed progress instruction to a request.
 */
export const Progress = Rpc.define({
  id: "opencode-tweaks.progress",
  methods: {
    configure: {
      input: {
        type: "object",
        properties: {
          estimate: { type: "boolean" },
          sessionID: { type: "string" },
          updates: { type: "string", enum: ["replies", "tools"] },
        },
        required: ["estimate"],
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
        },
        required: ["ok"],
        additionalProperties: false,
      } as const,
    },
  },
  events: {},
} as const)

/**
 * The Auto switch. The TUI owns the settings; the server registers the agents
 * and picks one model per role from the catalog it can see.
 */
export const Auto = Rpc.define({
  id: "opencode-tweaks.auto",
  methods: {
    configure: {
      input: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          profile: { type: "string", enum: ["free", "eco", "balanced", "result", "unlimited"] },
          conductorModel: { type: "string", enum: ["auto", "manual"] },
          planFirst: { type: "string", enum: ["auto", "always", "never"] },
          maxParallel: { type: "string", enum: ["auto", "1", "2", "3", "4", "5", "6"] },
          bestOfN: { type: "string", enum: ["auto", "off", "2", "3"] },
          repairs: { type: "number" },
          subagentHistory: { type: "string", enum: ["keep", "archive"] },
          worktrees: { type: "string", enum: ["auto", "always", "off"] },
          pruning: { type: "boolean" },
          toolOutputTokens: { type: "number" },
          trace: { type: "boolean" },
          traceDays: { type: "number" },
          spentToday: { type: "number" },
          modelPool: { type: "object", additionalProperties: { type: "boolean" } },
          providers: { type: "object", additionalProperties: { type: "boolean" } },
          benchmarks: { type: "string", enum: ["auto", "off"] },
          benchmarkDays: { type: "number" },
          benchmarkSources: { type: "object", additionalProperties: { type: "boolean" } },
          routingWeights: { type: "object", additionalProperties: { type: "number" } },
          variantRouting: { type: "boolean" },
          modelSpeed: { type: "object", additionalProperties: { type: "number" } },
        },
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
        },
        required: ["ok"],
        additionalProperties: false,
      } as const,
    },
    trace: {
      input: {
        type: "object",
        properties: {
          turn: { type: "string" },
        },
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          turn: { type: "string" },
          content: { type: "string" },
        },
        required: ["turn", "content"],
        additionalProperties: false,
      } as const,
    },
    calibrate: {
      input: {
        type: "object",
        properties: {
          models: { type: "number" },
          tasks: { type: "number" },
        },
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          entries: {
            type: "array",
            items: {
              type: "object",
              properties: {
                model: { type: "string" },
                passed: { type: "number" },
                total: { type: "number" },
                agreement: { type: "number" },
                score: { type: "number" },
              },
              required: ["model", "passed", "total", "agreement", "score"],
              additionalProperties: false,
            },
          },
          skipped: { type: "array", items: { type: "string" } },
          calls: { type: "number" },
        },
        required: ["entries", "skipped", "calls"],
        additionalProperties: false,
      } as const,
    },
    evaluate: {
      input: {
        type: "object",
        properties: {
          cases: { type: "number" },
          timeoutMs: { type: "number" },
          agent: { type: "string" },
        },
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          model: { type: "string" },
          passed: { type: "number" },
          total: { type: "number" },
          cost: { type: "number" },
          results: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                passed: { type: "boolean" },
                durationMs: { type: "number" },
                error: { type: "string" },
                directory: { type: "string" },
                checks: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      command: { type: "string" },
                      ok: { type: "boolean" },
                      code: { type: "number" },
                      output: { type: "string" },
                    },
                    required: ["command", "ok", "code", "output"],
                    additionalProperties: false,
                  },
                },
              },
              required: ["id", "passed", "durationMs", "checks"],
              additionalProperties: false,
            },
          },
        },
        required: ["model", "passed", "total", "cost", "results"],
        additionalProperties: false,
      } as const,
    },
    ranking: {
      input: {
        type: "object",
        properties: {
          role: { type: "string" },
        },
        required: ["role"],
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          role: { type: "string" },
          title: { type: "string" },
          profile: { type: "string" },
          contextTarget: { type: "number" },
          variantRouting: { type: "boolean" },
          entries: {
            type: "array",
            items: {
              type: "object",
              properties: {
                model: { type: "string" },
                name: { type: "string" },
                provider: { type: "string" },
                total: { type: "number" },
                parts: { type: "object", additionalProperties: { type: "number" } },
                context: { type: "number" },
                price: { type: "number" },
                free: { type: "boolean" },
                reasoning: { type: "boolean" },
                variants: { type: "number" },
                speed: { type: "number" },
                variant: { type: "string" },
                variantList: { type: "array", items: { type: "string" } },
                effort: { type: "number" },
                chosen: { type: "boolean" },
                benchmarked: { type: "boolean" },
              },
              required: [
                "model",
                "name",
                "provider",
                "total",
                "parts",
                "context",
                "price",
                "free",
                "reasoning",
                "variants",
                "speed",
                "variant",
                "variantList",
                "effort",
                "chosen",
                "benchmarked",
              ],
              additionalProperties: false,
            },
          },
        },
        required: ["role", "title", "profile", "contextTarget", "variantRouting", "entries"],
        additionalProperties: false,
      } as const,
    },
    benchmarks: {
      input: {
        type: "object",
        properties: {
          refresh: { type: "boolean" },
        },
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          generatedAt: { type: "number" },
          sources: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                title: { type: "string" },
                ok: { type: "boolean" },
                models: { type: "number" },
                scores: { type: "number" },
                error: { type: "string" },
                fetchedAt: { type: "number" },
              },
              required: ["id", "title", "ok", "models", "scores"],
              additionalProperties: false,
            },
          },
          models: { type: "number" },
          profiles: { type: "number" },
          coverage: { type: "number" },
          leaders: {
            type: "array",
            items: {
              type: "object",
              properties: {
                skill: { type: "string" },
                models: { type: "array", items: { type: "string" } },
              },
              required: ["skill", "models"],
              additionalProperties: false,
            },
          },
        },
        required: ["generatedAt", "sources", "models", "profiles", "coverage", "leaders"],
        additionalProperties: false,
      } as const,
    },
    status: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          profile: { type: "string" },
          agents: {
            type: "array",
            items: {
              type: "object",
              properties: {
                role: { type: "string" },
                model: { type: "string" },
              },
              required: ["role", "model"],
              additionalProperties: false,
            },
          },
        },
        required: ["enabled", "profile", "agents"],
        additionalProperties: false,
      } as const,
    },
  },
  events: {},
} as const)

const portableEntrySchema = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    title: { type: "string" },
    updatedAt: { type: "number" },
    size: { type: "number" },
    path: { type: "string" },
    status: { type: "string", enum: ["ok", "invalid"] },
    locked: { type: "boolean" },
    error: { type: "string" },
  },
  required: ["sessionID", "title", "updatedAt", "size", "path", "status"],
  additionalProperties: false,
} as const

/**
 * The transfer is the native session export. Its fields are already validated
 * by the server store, so the RPC schema describes the envelope and lets the
 * nested JSON ride along.
 */
const portableTransferSchema = {
  type: "object",
  properties: {
    info: { type: "object", additionalProperties: true },
    messages: {
      type: "array",
      items: { type: "object", additionalProperties: true },
    },
  },
  required: ["info", "messages"],
  additionalProperties: false,
} as const

export const Portable = Rpc.define({
  id: "opencode-tweaks.portable",
  methods: {
    scan: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          directory: { type: "string" },
          entries: {
            type: "array",
            items: portableEntrySchema,
          },
        },
        required: ["directory", "entries"],
        additionalProperties: false,
      } as const,
    },
    read: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          password: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          data: portableTransferSchema,
          locked: { type: "boolean" },
          error: { type: "string" },
        },
        additionalProperties: false,
      } as const,
    },
    verify: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          password: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
        },
        required: ["ok"],
        additionalProperties: false,
      } as const,
    },
    write: {
      input: {
        type: "object",
        properties: {
          data: portableTransferSchema,
          force: { type: "boolean" },
          createOnly: { type: "boolean" },
          expectedUpdatedAt: { type: "number" },
          anonymize: { type: "boolean" },
          password: { type: "string" },
        },
        required: ["data"],
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          path: { type: "string" },
        },
        required: ["path"],
        additionalProperties: false,
      } as const,
    },
    remove: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          expectedUpdatedAt: { type: "number" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          removed: { type: "boolean" },
        },
        required: ["removed"],
        additionalProperties: false,
      } as const,
    },
    rekey: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          currentPassword: { type: "string" },
          nextPassword: { type: "string" },
          anonymize: { type: "boolean" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          path: { type: "string" },
        },
        required: ["path"],
        additionalProperties: false,
      } as const,
    },
    recovery: {
      input: {
        type: "object",
        properties: {
          data: portableTransferSchema,
        },
        required: ["data"],
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          path: { type: "string" },
        },
        required: ["path"],
        additionalProperties: false,
      } as const,
    },
    vaultAvailable: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          available: { type: "boolean" },
        },
        required: ["available"],
        additionalProperties: false,
      } as const,
    },
    vaultGet: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          password: { type: "string" },
        },
        additionalProperties: false,
      } as const,
    },
    vaultSet: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          password: { type: "string" },
        },
        required: ["sessionID", "password"],
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          stored: { type: "boolean" },
        },
        required: ["stored"],
        additionalProperties: false,
      } as const,
    },
    vaultRemove: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          removed: { type: "boolean" },
        },
        required: ["removed"],
        additionalProperties: false,
      } as const,
    },
    cleanup: {
      input: {
        type: "object",
        properties: {
          path: { type: "string" },
        },
        required: ["path"],
        additionalProperties: false,
      } as const,
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
        },
        required: ["ok"],
        additionalProperties: false,
      } as const,
    },
  },
  events: {},
} as const)
