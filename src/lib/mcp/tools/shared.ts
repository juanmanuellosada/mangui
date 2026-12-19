import { z } from "zod"

export const uuid = z.uuid()

/** `YYYY-MM-DD`, and a real calendar day (2026-02-31 is rejected). */
export const dateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "formato YYYY-MM-DD")
  .refine((value) => {
    const d = new Date(`${value}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
  }, "fecha inexistente")

/** Positive amount with at most two decimals (numeric(18,2)). */
export const money = z
  .number()
  .positive("debe ser mayor a 0")
  .max(1e13, "monto demasiado grande")
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "máximo 2 decimales")

export const currencyEnum = z.enum(["ARS", "USD"])
export const dollarTypeEnum = z.enum(["oficial", "blue", "mep", "ccl", "tarjeta"])

export function formatIssues(error: z.ZodError, root = ""): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.reduce<string>(
      (acc, part) => (typeof part === "number" ? `${acc}[${part}]` : acc ? `${acc}.${String(part)}` : String(part)),
      root
    )
    return `${path || "entrada"}: ${issue.message}`
  })
}

/** Escapes a value for use inside a PostgREST ilike pattern or `.or()` string. */
export function escapeIlike(value: string): string {
  return value.replace(/[%_(),\\]/g, (c) => `\\${c}`)
}

export type AccountRef = { id: string; type: string; currency: string }
export type CategoryRef = { id: string; type: string }

/** PostgREST errors are plain objects, not Error instances. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error) {
    const { message, details, hint } = error as { message: unknown; details?: unknown; hint?: unknown }
    return [message, details, hint].filter((part) => typeof part === "string" && part).join(" — ")
  }
  return String(error)
}
