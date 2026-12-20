-- mcp_apply_batch: the atomic write path of the MCP "registrar_lote" tool.
--
-- Writes an approved batch in ONE transaction: movements, transfers and
-- category_learning bumps. Any failure (a missing account, a category of the
-- wrong type, the converted-amount trigger, a CHECK, RLS) raises, so the whole
-- batch rolls back: nothing is half written.
--
-- SECURITY INVOKER on purpose: it runs with the caller's privileges, so RLS
-- applies exactly as for a direct insert. user_id always comes from auth.uid(),
-- never from the payload. The ownership checks below are explicit because a
-- foreign key does not consult RLS: without them a caller who knew another
-- user's account or category id could reference it.
--
-- Reuses the app's own invariants instead of redefining them:
--   * movements go through check_movement_converted_amount (0041/0044);
--   * learning goes through bump_category_learning (0045), the same RPC the
--     browser calls when a movement is saved.
--
-- Apply to the existing production database (idempotent, CREATE OR REPLACE):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/vps/mcp-batch.sql
-- It must run before the app version that calls it is deployed.

BEGIN;

CREATE OR REPLACE FUNCTION public.mcp_apply_batch(
  p_movements jsonb DEFAULT '[]'::jsonb,
  p_transfers jsonb DEFAULT '[]'::jsonb,
  p_learning  jsonb DEFAULT '[]'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_row jsonb;
  v_id uuid;
  v_movement_ids uuid[] := '{}';
  v_transfer_ids uuid[] := '{}';
  v_account_type public.account_type;
  v_category_type public.category_type;
  v_type public.movement_type;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  IF jsonb_typeof(p_movements) <> 'array' OR jsonb_typeof(p_transfers) <> 'array' OR jsonb_typeof(p_learning) <> 'array' THEN
    RAISE EXCEPTION 'El lote debe ser tres arreglos JSON';
  END IF;
  IF jsonb_array_length(p_movements) > 200 OR jsonb_array_length(p_transfers) > 50 OR jsonb_array_length(p_learning) > 200 THEN
    RAISE EXCEPTION 'Lote demasiado grande (máximo 200 movimientos, 50 transferencias y 200 aciertos)';
  END IF;

  -- Movements
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_movements) LOOP
    v_type := (v_row->>'type')::public.movement_type;

    SELECT a.type INTO v_account_type
      FROM public.accounts a WHERE a.id = (v_row->>'account_id')::uuid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'La cuenta % no existe', v_row->>'account_id';
    END IF;
    IF v_type = 'income' AND v_account_type = 'tarjeta_credito' THEN
      RAISE EXCEPTION 'Un ingreso no puede ir a una tarjeta de crédito';
    END IF;

    IF v_row->>'category_id' IS NOT NULL THEN
      SELECT c.type INTO v_category_type
        FROM public.categories c WHERE c.id = (v_row->>'category_id')::uuid;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'La categoría % no existe', v_row->>'category_id';
      END IF;
      IF v_category_type::text <> v_type::text THEN
        RAISE EXCEPTION 'La categoría % es de tipo %, y el movimiento es %', v_row->>'category_id', v_category_type, v_type;
      END IF;
    END IF;

    INSERT INTO public.movements (
      user_id, type, amount, original_currency, converted_amount, dollar_type,
      account_id, category_id, date, note, tags, is_future
    ) VALUES (
      v_uid,
      v_type,
      (v_row->>'amount')::numeric,
      (v_row->>'original_currency')::public.currency,
      (v_row->>'converted_amount')::numeric,
      v_row->>'dollar_type',
      (v_row->>'account_id')::uuid,
      (v_row->>'category_id')::uuid,
      (v_row->>'date')::date,
      v_row->>'note',
      ARRAY(SELECT jsonb_array_elements_text(coalesce(v_row->'tags', '[]'::jsonb))),
      coalesce((v_row->>'is_future')::boolean, false)
    ) RETURNING id INTO v_id;
    v_movement_ids := v_movement_ids || v_id;
  END LOOP;

  -- Transfers
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_transfers) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = (v_row->>'from_account_id')::uuid) THEN
      RAISE EXCEPTION 'La cuenta de origen % no existe', v_row->>'from_account_id';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = (v_row->>'to_account_id')::uuid) THEN
      RAISE EXCEPTION 'La cuenta de destino % no existe', v_row->>'to_account_id';
    END IF;

    INSERT INTO public.transfers (
      user_id, from_account_id, to_account_id, from_amount, to_amount, date, note, is_future
    ) VALUES (
      v_uid,
      (v_row->>'from_account_id')::uuid,
      (v_row->>'to_account_id')::uuid,
      (v_row->>'from_amount')::numeric,
      (v_row->>'to_amount')::numeric,
      (v_row->>'date')::date,
      v_row->>'note',
      coalesce((v_row->>'is_future')::boolean, false)
    ) RETURNING id INTO v_id;
    v_transfer_ids := v_transfer_ids || v_id;
  END LOOP;

  -- Category learning (bump_category_learning is SECURITY DEFINER and does not
  -- check the category's owner, so the check is here).
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_learning) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.categories c WHERE c.id = (v_row->>'category_id')::uuid) THEN
      RAISE EXCEPTION 'La categoría % no existe', v_row->>'category_id';
    END IF;
    PERFORM public.bump_category_learning(v_row->>'merchant_key', (v_row->>'category_id')::uuid);
  END LOOP;

  RETURN jsonb_build_object('movements', to_jsonb(v_movement_ids), 'transfers', to_jsonb(v_transfer_ids));
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_apply_batch(jsonb, jsonb, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.mcp_apply_batch(jsonb, jsonb, jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.mcp_apply_batch(jsonb, jsonb, jsonb) TO authenticated;

-- PostgREST caches the schema: without this, a new function answers PGRST202
-- (404, "not found in the schema cache"). Delivered on COMMIT.
NOTIFY pgrst, 'reload schema';

COMMIT;
