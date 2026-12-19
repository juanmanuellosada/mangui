import { describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
import type { McpServer, ServerContext } from "@modelcontextprotocol/server"
import { initializeMcpServer } from "./server"
import { toAuthInfo, type McpPrincipal } from "./auth"
import { fakeClient } from "./tools/test-helpers"

const READ_TOOLS = [
  "listar_cuentas",
  "listar_categorias",
  "consultar_movimientos",
  "consultar_transferencias",
  "listar_aprendizaje_categorias",
  "listar_reglas",
]
const WRITE_TOOLS = ["registrar_lote", "corregir_fila"]

const principal: McpPrincipal = {
  userId: "11111111-1111-4111-8111-111111111111",
  clientId: "client-abc",
  isDemo: false,
  token: "t",
}

function ctxFor(p: McpPrincipal | null): ServerContext {
  return { http: p ? { authInfo: toAuthInfo(p) } : undefined } as unknown as ServerContext
}

function register(createClient = vi.fn(() => fakeClient({}).client)) {
  const registerTool = vi.fn()
  initializeMcpServer({ registerTool } as unknown as McpServer, { createClient })
  const tools = new Map<string, { config: Record<string, unknown>; handler: (args: unknown, ctx: ServerContext) => Promise<{ isError?: boolean; content: { text: string }[] }> }>()
  for (const [name, config, handler] of registerTool.mock.calls) tools.set(name, { config, handler })
  return { tools, createClient }
}

describe("initializeMcpServer", () => {
  it("registers the read and write tools, each with an input schema", () => {
    const { tools } = register()
    expect([...tools.keys()].sort()).toEqual([...READ_TOOLS, ...WRITE_TOOLS].sort())
    for (const { config } of tools.values()) expect(config.inputSchema).toBeDefined()
  })

  it("offers no delete tool and nothing about plan or billing", () => {
    const { tools } = register()
    for (const [name, { config }] of tools) {
      expect(name).not.toMatch(/borr|elimin|delete|remove|plan|billing|mp_/i)
      expect(JSON.stringify(config.inputSchema ? Object.keys((config.inputSchema as { shape: object }).shape) : [])).not.toMatch(
        /plan|billing|mp_|subscription/i
      )
    }
  })

  it.each(WRITE_TOOLS)("%s refuses the demo user without touching the database", async (name) => {
    const { tools, createClient } = register()
    const result = await tools.get(name)!.handler(
      name === "registrar_lote"
        ? { movements: [] }
        : { table: "movements", id: principal.userId, changes: { note: "x" } },
      ctxFor({ ...principal, isDemo: true })
    )
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(/demo/i)
    expect(createClient).not.toHaveBeenCalled()
  })

  it.each([...READ_TOOLS, ...WRITE_TOOLS])("%s refuses a call without an authenticated principal", async (name) => {
    const { tools, createClient } = register()
    const result = await tools.get(name)!.handler({}, ctxFor(null))
    expect(result.isError).toBe(true)
    expect(createClient).not.toHaveBeenCalled()
  })

  it("builds the database client from the principal of the request", async () => {
    const { tools, createClient } = register()
    await tools.get("listar_categorias")!.handler({}, ctxFor(principal))
    expect(createClient).toHaveBeenCalledWith(expect.objectContaining({ userId: principal.userId, clientId: principal.clientId }))
  })

  it("lets the demo user read", async () => {
    const { tools, createClient } = register()
    const result = await tools.get("listar_categorias")!.handler({}, ctxFor({ ...principal, isDemo: true }))
    expect(result.isError).toBeFalsy()
    expect(createClient).toHaveBeenCalled()
  })
})
