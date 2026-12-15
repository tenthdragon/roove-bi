-- Apply before the app. No historical counts, batches or ledger rows are rewritten.
-- Only the permission-checked server actions can call these functions.
CREATE FUNCTION public.warehouse_save_opname_counts(
  p_workspace_id uuid, p_session_id integer, p_counts jsonb
) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  saved integer;
  phase text;
BEGIN
  -- A late draft must never overwrite a session already in review or completed.
  SELECT status INTO phase FROM public.warehouse_stock_opname_sessions
    WHERE workspace_id = p_workspace_id AND id = p_session_id FOR UPDATE;
  IF phase IS DISTINCT FROM 'counting' THEN RAISE EXCEPTION 'Stock opname ini tidak sedang dalam fase hitung'; END IF;
  IF jsonb_typeof(p_counts) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Daftar hitungan tidak valid.';
  END IF;

  -- Compare the supplied baseline, but always compute the variance from the stored value.
  WITH submitted AS (
    SELECT id, sebelum_so, coalesce(is_skipped, false) AS skipped,
           CASE WHEN is_skipped THEN NULL ELSE sesudah_so END AS qty
    FROM jsonb_to_recordset(p_counts) AS x(id integer, sebelum_so numeric, sesudah_so numeric, is_skipped boolean)
  )
  UPDATE public.warehouse_stock_opname o
  SET sesudah_so = s.qty, is_skipped = s.skipped, selisih = coalesce(s.qty - o.sebelum_so, 0)
  FROM submitted s
  WHERE o.workspace_id = p_workspace_id AND o.session_id = p_session_id AND o.id = s.id
    AND o.sebelum_so = s.sebelum_so AND (s.qty IS NULL OR (s.qty >= 0 AND s.qty < 'Infinity'::numeric));
  GET DIAGNOSTICS saved = ROW_COUNT;
  IF saved <> jsonb_array_length(p_counts) THEN
    RAISE EXCEPTION 'Item atau saldo awal stock opname tidak sesuai. Muat ulang sesi.';
  END IF;
  RETURN saved;
END;
$$;

CREATE FUNCTION public.warehouse_approve_opname(
  p_workspace_id uuid, p_session_id integer, p_actor_id uuid, p_reviewed jsonb
) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  item public.warehouse_stock_opname%ROWTYPE;
  lot public.warehouse_batches%ROWTYPE;
  product public.warehouse_products%ROWTYPE;
  adjusted integer := 0;
  seen integer := 0;
  remaining numeric;
  deducted numeric;
  available numeric;
  adjustment_code text := 'SO-ADJ-' || p_session_id;
  memo text;
  target_id integer;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'Pengguna tidak ditemukan.'; END IF;
  IF jsonb_typeof(p_reviewed) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Rincian persetujuan tidak lengkap. Muat ulang dan tinjau kembali.';
  END IF;
  -- Approval, a retry after a lost response, and a return to counting compete for this same row.
  PERFORM 1 FROM public.warehouse_stock_opname_sessions
    WHERE workspace_id = p_workspace_id AND id = p_session_id AND status = 'reviewing'
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Stock opname ini tidak siap di-approve'; END IF;
  IF EXISTS (SELECT 1 FROM public.warehouse_stock_ledger
             WHERE workspace_id = p_workspace_id AND reference_type = 'opname'
               AND notes LIKE '[SO#' || p_session_id || ']%') THEN
    RAISE EXCEPTION 'Stock opname ini sudah pernah di-adjust';
  END IF;

  -- All writes, including the last status update, roll back on any exception.
  -- Consistent product order, then batch locks, as in reclassification and FIFO.
  FOR item IN SELECT * FROM public.warehouse_stock_opname
    WHERE workspace_id = p_workspace_id AND session_id = p_session_id
    ORDER BY warehouse_product_id, id FOR UPDATE
  LOOP
    seen := seen + 1;
    IF (p_reviewed -> item.id::text) IS DISTINCT FROM
        jsonb_build_array(item.warehouse_product_id, item.sebelum_so, item.sesudah_so, item.is_skipped) THEN
      RAISE EXCEPTION 'Hasil hitung sudah berubah. Muat ulang dan tinjau kembali.';
    END IF;
    IF item.is_skipped THEN CONTINUE; END IF;
    IF item.sesudah_so IS NULL THEN RAISE EXCEPTION 'Masih ada item stock opname yang belum dihitung'; END IF;
    IF item.sesudah_so < 0 OR item.sesudah_so >= 'Infinity'::numeric
       OR item.sebelum_so IS NULL OR abs(item.sebelum_so) >= 'Infinity'::numeric
       OR item.selisih IS DISTINCT FROM item.sesudah_so - item.sebelum_so THEN
      RAISE EXCEPTION 'Selisih stock opname tidak valid. Kembali ke fase hitung dan simpan ulang.';
    END IF;
    IF item.selisih = 0 THEN CONTINUE; END IF;
    SELECT * INTO product FROM public.warehouse_products
      WHERE id = item.warehouse_product_id AND owner_workspace_id = p_workspace_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Produk gudang tidak ditemukan di workspace aktif.'; END IF;

    memo := format('[SO#%s] Stock Opname: %s — %s (%s → %s)',
      p_session_id, item.opname_label, item.product_name, item.sebelum_so, item.sesudah_so);
    target_id := NULL;
    IF item.selisih < 0 THEN
      remaining := -item.selisih;
      available := 0;
      FOR lot IN SELECT * FROM public.warehouse_batches
        WHERE warehouse_product_id = product.id AND workspace_id = p_workspace_id AND is_active AND current_qty > 0
        ORDER BY expired_date NULLS LAST, created_at, id FOR UPDATE
      LOOP
        available := available + lot.current_qty;
        deducted := least(remaining, lot.current_qty);
        UPDATE public.warehouse_batches SET current_qty = current_qty - deducted
          WHERE id = lot.id AND workspace_id = p_workspace_id AND current_qty >= deducted;
        IF NOT FOUND THEN RAISE EXCEPTION 'Stok batch berubah. Muat ulang sesi.'; END IF;
        INSERT INTO public.warehouse_stock_ledger
          (workspace_id, warehouse_product_id, batch_id, movement_type, quantity, reference_type, notes, created_by)
          VALUES (p_workspace_id, product.id, lot.id, 'ADJUST', -deducted, 'opname',
                  memo || ' • Batch ' || lot.batch_code, p_actor_id);
        remaining := remaining - deducted;
        EXIT WHEN remaining = 0;
      END LOOP;
      IF available > 0 AND remaining > 0 THEN
        RAISE EXCEPTION 'Stok batch % tidak cukup untuk sync hasil SO. Batch tersedia %, sedangkan koreksi SO %.',
          item.product_name, available, -item.selisih;
      END IF;
      IF remaining = 0 THEN
        adjusted := adjusted + 1;
        CONTINUE;
      END IF;
      -- Keep the existing ledger-only deficit when there are no positive active batches.
    ELSIF EXISTS (SELECT FROM public.warehouse_batches
                  WHERE workspace_id = p_workspace_id AND warehouse_product_id = product.id AND is_active) THEN
      INSERT INTO public.warehouse_batches AS b
        (workspace_id, warehouse_product_id, batch_code, expired_date, initial_qty, current_qty)
        VALUES (p_workspace_id, product.id, adjustment_code, NULL, 0, item.selisih)
      ON CONFLICT (warehouse_product_id, batch_code) DO UPDATE
        SET current_qty = b.current_qty + excluded.current_qty, expired_date = NULL
        WHERE b.workspace_id = p_workspace_id AND b.is_active AND b.current_qty + excluded.current_qty >= 0
      RETURNING id INTO target_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'Batch penyesuaian tidak valid.'; END IF;
      memo := memo || ' • Batch ' || adjustment_code;
    END IF;
    INSERT INTO public.warehouse_stock_ledger
      (workspace_id, warehouse_product_id, batch_id, movement_type, quantity, reference_type, notes, created_by)
      VALUES (p_workspace_id, product.id, target_id, 'ADJUST', item.selisih, 'opname', memo, p_actor_id);
    adjusted := adjusted + 1;
  END LOOP;
  IF seen = 0 THEN RAISE EXCEPTION 'Sesi stock opname tidak memiliki item.'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_reviewed)) <> seen THEN
    RAISE EXCEPTION 'Hasil hitung sudah berubah. Muat ulang dan tinjau kembali.';
  END IF;

  UPDATE public.warehouse_stock_opname_sessions SET status = 'completed', completed_at = clock_timestamp()
    WHERE workspace_id = p_workspace_id AND id = p_session_id AND status = 'reviewing';
  IF NOT FOUND THEN RAISE EXCEPTION 'Stock opname ini tidak siap di-approve'; END IF;
  RETURN adjusted;
END;
$$;

REVOKE ALL ON FUNCTION public.warehouse_save_opname_counts(uuid,integer,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.warehouse_approve_opname(uuid,integer,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_save_opname_counts(uuid,integer,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.warehouse_approve_opname(uuid,integer,uuid,jsonb) TO service_role;
