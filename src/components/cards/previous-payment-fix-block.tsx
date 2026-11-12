"use client"

import { format, parseISO } from "date-fns"
import { es } from "date-fns/locale"
import { formatCurrency, cn } from "@/lib/utils"
import type { PreviousPaymentFix } from "@/lib/statement-previous-payment"

/**
 * Bloque de revisión: el banco acreditó una devolución contra el resumen
 * anterior, así que el pago real fue menor al registrado. El usuario confirma
 * (o no) la corrección al aplicar; nada se corrige solo.
 */
export function PreviousPaymentFixBlock({
  fix,
  checked,
  onCheckedChange,
}: {
  fix: PreviousPaymentFix
  checked: boolean
  onCheckedChange: (v: boolean) => void
}) {
  const cierre = format(parseISO(fix.close_date), "dd/MM", { locale: es })
  const rows: { currency: "ARS" | "USD"; current: number | null; real: number }[] = []
  if (fix.real_paid_ars != null) rows.push({ currency: "ARS", current: fix.current_paid_ars, real: fix.real_paid_ars })
  if (fix.real_paid_usd != null) rows.push({ currency: "USD", current: fix.current_paid_usd, real: fix.real_paid_usd })

  return (
    <label
      className={cn(
        "flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 cursor-pointer",
        !checked && "opacity-60"
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onCheckedChange(e.target.checked)}
        className="h-4 w-4 mt-1 rounded border-input accent-amber-600 cursor-pointer flex-shrink-0"
        aria-label="Corregir el pago registrado"
      />
      <div className="flex-1 min-w-0 space-y-1">
        <p className="text-xs font-bold text-amber-600 uppercase tracking-wider">
          Pago del resumen anterior (cierre {cierre})
        </p>
        {rows.map((r) => (
          <p key={r.currency} className="text-sm">
            Registrado{" "}
            <span className="tabular-nums line-through text-muted-foreground">
              {formatCurrency(r.current ?? 0, r.currency)}
            </span>
            , según el banco pagaste{" "}
            <span className="tabular-nums font-bold">{formatCurrency(r.real, r.currency)}</span>.
          </p>
        ))}
        <p className="text-[11px] text-muted-foreground">
          El reintegro ya se descontó en ese pago.
        </p>
        <p className="text-xs font-medium">Corregir el pago registrado</p>
      </div>
    </label>
  )
}
