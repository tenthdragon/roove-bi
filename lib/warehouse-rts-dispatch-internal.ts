import type { createServiceSupabase } from './supabase-server';
import { QUANTITY_EPSILON } from './warehouse-ledger-internal';
import { buildWarehouseIssueSummary, type ScalevOrderWarehouseAssessment } from './warehouse-order-state-internal';

type WarehouseRtsVerificationScope = 'pre_go_live' | 'post_go_live';
interface WarehouseRtsVerificationQueueItem {
  warehouse_product_id: number;
  scalev_product_summary: string;
  expected_qty: number;
}

function buildWarehouseRtsVerificationQueueItems(
  assessment: ScalevOrderWarehouseAssessment,
): WarehouseRtsVerificationQueueItem[] {
  const grouped = new Map<number, { expected_qty: number; labels: Set<string> }>();

  for (const target of assessment.targets) {
    const productId = Number(target.warehouse_product_id || 0);
    if (!productId) continue;
    if (!grouped.has(productId)) {
      grouped.set(productId, {
        expected_qty: 0,
        labels: new Set<string>(),
      });
    }

    const bucket = grouped.get(productId)!;
    bucket.expected_qty += Number(target.quantity || 0);
    if (target.scalev_product_name) {
      bucket.labels.add(String(target.scalev_product_name).trim());
    }
  }

  return Array.from(grouped.entries())
    .map(([warehouse_product_id, value]) => ({
      warehouse_product_id,
      scalev_product_summary: Array.from(value.labels).filter(Boolean).join(', '),
      expected_qty: Number(value.expected_qty || 0),
    }))
    .filter((item) => item.expected_qty > QUANTITY_EPSILON);
}

export async function cancelPendingWarehouseRtsVerification(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  scalevOrderId: number,
  orderStatus?: string | null,
) {
  const { data, error } = await svc
    .from('warehouse_rts_verifications')
    .update({
      status: 'cancelled',
      order_status: orderStatus || null,
      updated_at: new Date().toISOString(),
    })
    .eq('workspace_id', workspaceId)
    .eq('scalev_order_id', scalevOrderId)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return data ? Number(data.id) : null;
}

async function upsertPendingWarehouseRtsVerification(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  input: {
    assessment: ScalevOrderWarehouseAssessment;
    scope: WarehouseRtsVerificationScope;
    expectedTotalQty: number;
    notes?: string | null;
    items: WarehouseRtsVerificationQueueItem[];
  },
): Promise<{ verificationId: number; existingCompleted: boolean; existingId?: number | null }> {
  const { order } = input.assessment;
  const { data, error } = await svc.rpc('warehouse_refresh_rts_queue', {
    p_workspace_id: workspaceId,
    p_order_key: order.id,
    p_header: {
      order_id: order.order_id,
      business_code: order.business_code || null,
      order_status: order.status || null,
      scope: input.scope,
      expected_total_qty: Number(input.expectedTotalQty || 0),
      notes: input.notes?.trim() || null,
    },
    p_items: input.items,
  });
  if (error) throw error;
  if (!data?.verificationId) throw new Error('Antrean verifikasi RTS tidak tersedia.');
  return data;
}

export async function queueWarehouseRtsVerification(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  assessment: ScalevOrderWarehouseAssessment,
  scope: WarehouseRtsVerificationScope,
) {
  const issueSummary = buildWarehouseIssueSummary(assessment);
  if (!assessment.mapping || assessment.productLines.length === 0) {
    const header = await upsertPendingWarehouseRtsVerification(svc, workspaceId, {
      assessment,
      scope,
      items: [],
      expectedTotalQty: assessment.productLines.reduce((sum, line) => sum + Number(line.quantity || 0), 0),
      notes: issueSummary.problem_detail,
    });

    if (header.existingCompleted) {
      return {
        action: 'rts_already_verified',
        reversed: 0,
        deducted: 0,
        skipped: assessment.skippedIgnored,
        unmapped_products: assessment.unmappedProducts,
        verification_id: header.verificationId,
      };
    }

    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
      verification_id: header.verificationId,
      ...issueSummary,
    };
  }

  const items = buildWarehouseRtsVerificationQueueItems(assessment);
  if (items.length === 0) {
    const header = await upsertPendingWarehouseRtsVerification(svc, workspaceId, {
      assessment,
      scope,
      items: [],
      expectedTotalQty: assessment.productLines.reduce((sum, line) => sum + Number(line.quantity || 0), 0),
      notes: issueSummary.problem_detail,
    });

    if (header.existingCompleted) {
      return {
        action: 'rts_already_verified',
        reversed: 0,
        deducted: 0,
        skipped: assessment.skippedIgnored,
        unmapped_products: assessment.unmappedProducts,
        verification_id: header.verificationId,
      };
    }

    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
      verification_id: header.verificationId,
      ...issueSummary,
    };
  }

  const expectedTotalQty = items.reduce((sum, item) => sum + Number(item.expected_qty || 0), 0);
  const header = await upsertPendingWarehouseRtsVerification(svc, workspaceId, {
    assessment,
    scope,
    items,
    expectedTotalQty,
    notes: assessment.unmappedProducts.length > 0 ? issueSummary.problem_detail : null,
  });
  if (header.existingCompleted) {
    return {
      action: 'rts_already_verified',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
      verification_id: header.verificationId,
    };
  }
  const verificationId = header.verificationId;

  const action = assessment.unmappedProducts.length > 0
    ? 'rts_verification_partial'
    : header.existingId
      ? 'rts_verification_pending'
      : 'rts_verification_needed';

  return {
    action,
    reversed: 0,
    deducted: 0,
    skipped: assessment.skippedIgnored,
    unmapped_products: assessment.unmappedProducts,
    verification_id: verificationId,
    ...(assessment.unmappedProducts.length > 0 ? buildWarehouseIssueSummary(assessment) : {}),
  };
}
