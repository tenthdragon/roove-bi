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
  const { data, error } = await svc.rpc('warehouse_reconcile_scalev_order', {
    p_workspace_id: workspaceId,
    p_scalev_order_id: order.id,
    p_order_id: order.order_id,
    p_status: order.status ?? null,
    p_effective_at: order.shipped_time || order.completed_time || null,
    p_expected: [], p_targets: [], p_reversal_note: null,
    p_guard: {
      synced_at: order.synced_at ?? null,
      lines: input.assessment.productLines,
      queue: 'refresh',
      header: {
        order_id: order.order_id,
        business_code: order.business_code || null,
        order_status: order.status || null,
        scope: input.scope,
        expected_total_qty: Number(input.expectedTotalQty || 0),
        notes: input.notes?.trim() || null,
      },
      items: input.items,
    },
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
