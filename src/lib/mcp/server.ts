import type { CallToolResult, McpServer, ServerContext } from "@modelcontextprotocol/server"
import type { z } from "zod"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/database.types"
import { principalFromAuthInfo, type McpPrincipal } from "./auth"
import { createMcpClient } from "./client"
import { registrarLote, registrarLoteInputSchema } from "./tools/batch"
import { describeError } from "./tools/shared"
import { corregirFila, corregirInputSchema } from "./tools/correct"
import {
  consultarMovimientos,
  consultarMovimientosInputSchema,
  consultarTransferencias,
  consultarTransferenciasInputSchema,
  listarAprendizaje,
  listarAprendizajeInputSchema,
  listarCategorias,
  listarCategoriasInputSchema,
  listarCuentas,
  listarCuentasInputSchema,
  listarReglas,
  listarReglasInputSchema,
} from "./tools/read"

type Client = SupabaseClient<Database>
type ToolConfig = { title: string; description: string; inputSchema: z.ZodType }
type Deps = { createClient?: (who: McpPrincipal) => Client }

function textResult(value: unknown, isError = false): CallToolResult {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2)
  return { content: [{ type: "text", text }], isError }
}

/**
 * The route already answers 401 to any request without a verified token and
 * live grant, so a tool call without a principal cannot happen; this is the
 * defensive second line, not the expected path.
 */
function principalOf(ctx: ServerContext): McpPrincipal | null {
  return principalFromAuthInfo(ctx.http?.authInfo)
}

const NOT_AUTHENTICATED = "No autenticado: falta una autorización verificada."
const DEMO_WRITE_REFUSED = "La cuenta demo es de solo lectura: no puede escribir."

/**
 * mangui's MCP server. Every tool runs as the user who authorized the
 * connection, through PostgREST with a short token for that user (never
 * service_role), so RLS applies as in the app. There is no delete tool and no
 * tool reaches plan or billing data; the two write tools refuse the demo user.
 */
export function initializeMcpServer(server: McpServer, deps: Deps = {}): void {
  const clientFor = deps.createClient ?? createMcpClient

  function read<Args>(
    name: string,
    config: ToolConfig,
    run: (client: Client, args: Args) => Promise<unknown>
  ) {
    // The SDK validates `args` against inputSchema (a Standard Schema) before the handler runs.
    const handler = async (args: Args, ctx: ServerContext) => {
      const principal = principalOf(ctx)
      if (!principal) return textResult(NOT_AUTHENTICATED, true)
      try {
        const result = await run(clientFor(principal), args)
        if (result && typeof result === "object" && "ok" in result && (result as { ok: boolean }).ok === false) {
          return textResult((result as unknown as { error: string }).error, true)
        }
        return textResult(result)
      } catch (error) {
        return textResult(`Error al leer: ${describeError(error)}`, true)
      }
    }
    server.registerTool(name, config as never, handler as never)
  }

  read(
    "listar_cuentas",
    {
      title: "Listar cuentas",
      description:
        "Cuentas del usuario con su saldo actual (current_balance, vista account_balances: ya descuenta " +
        "movimientos, transferencias y cuotas; excluye movimientos futuros). Devuelve id, nombre, tipo, " +
        "moneda y número de cuenta. Los ids de acá son los que esperan las demás herramientas.",
      inputSchema: listarCuentasInputSchema,
    },
    (client) => listarCuentas(client)
  )

  read(
    "listar_categorias",
    {
      title: "Listar categorías",
      description: "Categorías de ingreso y de gasto del usuario (id, nombre, tipo).",
      inputSchema: listarCategoriasInputSchema,
    },
    (client) => listarCategorias(client)
  )

  read(
    "consultar_movimientos",
    {
      title: "Consultar movimientos",
      description:
        "Movimientos (ingresos y gastos), del más nuevo al más viejo. Filtros: cuenta, categoría, tipo, rango " +
        "de fechas, etiqueta exacta y texto en la nota. Pagina: si la respuesta trae truncated:true, repetir " +
        "con cursor = next_cursor; no asumir que son todos los que hay.",
      inputSchema: consultarMovimientosInputSchema,
    },
    consultarMovimientos
  )

  read(
    "consultar_transferencias",
    {
      title: "Consultar transferencias",
      description:
        "Transferencias entre cuentas, de la más nueva a la más vieja. Filtros: cuenta (de origen o de " +
        "destino) y rango de fechas. Pagina igual que consultar_movimientos (truncated / next_cursor).",
      inputSchema: consultarTransferenciasInputSchema,
    },
    consultarTransferencias
  )

  read(
    "listar_aprendizaje_categorias",
    {
      title: "Listar aprendizaje de categorías",
      description:
        "Aprendizaje implícito de categorías (category_learning): para cada clave de comercio, qué categoría " +
        "eligió el usuario y cuántas veces (hit_count). Pagina (truncated / next_cursor).",
      inputSchema: listarAprendizajeInputSchema,
    },
    listarAprendizaje
  )

  read(
    "listar_reglas",
    {
      title: "Listar reglas automáticas",
      description:
        "Reglas automáticas (auto_rules) con sus condiciones y la acción (cuenta y categoría que asignan), " +
        "por prioridad. Pagina (truncated / next_cursor).",
      inputSchema: listarReglasInputSchema,
    },
    listarReglas
  )

  function write<Args>(
    name: string,
    config: ToolConfig,
    run: (client: Client, args: Args) => Promise<{ ok: boolean } & Record<string, unknown>>
  ) {
    // The SDK validates `args` against inputSchema (a Standard Schema) before the handler runs.
    const handler = async (args: Args, ctx: ServerContext) => {
      const principal = principalOf(ctx)
      if (!principal) return textResult(NOT_AUTHENTICATED, true)
      // The demo user is refused before any database client exists.
      if (principal.isDemo) return textResult(DEMO_WRITE_REFUSED, true)
      try {
        const result = await run(clientFor(principal), args)
        if (!result.ok) {
          const detail = (result.errors as string[] | undefined)?.join("\n") ?? String(result.error)
          return textResult(detail, true)
        }
        return textResult(result)
      } catch (error) {
        return textResult(`No se escribió nada: ${describeError(error)}`, true)
      }
    }
    server.registerTool(name, config as never, handler as never)
  }

  write(
    "registrar_lote",
    {
      title: "Registrar lote",
      description:
        "Registra un lote YA APROBADO por el usuario, todo o nada: movimientos (con etiquetas y nota tal " +
        "cual), transferencias y los aciertos de aprendizaje de categoría (learning, uno por categorización " +
        "aprobada). Si algo es inválido no se escribe nada y se devuelven todos los problemas. Un movimiento " +
        "en otra moneda que la de la cuenta solo va a una tarjeta de crédito y exige converted_amount. " +
        "Máximo 200 movimientos, 50 transferencias y 200 aciertos por llamada. No deduplica: no repetir " +
        "un lote ya registrado. No existe herramienta para borrar. La cuenta demo no puede escribir.",
      inputSchema: registrarLoteInputSchema,
    },
    registrarLote as never
  )

  write(
    "corregir_fila",
    {
      title: "Corregir fila",
      description:
        "Corrige UNA fila por id, solo si el usuario lo pidió. En movements solo account_id, category_id, " +
        "note, date y amount; en transfers solo from_account_id, to_account_id, from_amount, to_amount, note " +
        "y date. Cualquier otra columna rechaza la llamada. No borra. La cuenta demo no puede escribir.",
      inputSchema: corregirInputSchema,
    },
    (async (client: Client, args: Parameters<typeof corregirFila>[1]) => corregirFila(client, args)) as never
  )
}
