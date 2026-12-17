import { createServiceSupabase } from './service-supabase';
import {
  buildScalevOpsProjectionForBatch,
  SCALEV_OPS_CSV_HEADERS,
  type ScalevOpsProjectionResult,
} from './marketplace-intake-scalev-export';
import {
  reconcileMarketplaceIntakeBatchScalevIdentity,
  type MarketplaceIntakeScalevReconcileResult,
} from './marketplace-intake-scalev-reconcile';

const SCALEV_API_BASE_URL = 'https://api.scalev.id/v2';
const DEFAULT_SCALEV_UPLOAD_TZ = 'Asia/Jakarta';

type SenderBatchRow = {
  id: number;
  source_key: string;
  source_label: string;
  business_id: number;
  business_code: string;
  filename: string;
};

type SenderBusinessRow = {
  id: number;
  business_code: string;
  api_key: string | null;
};

export type MarketplaceIntakeScalevSendInput = {
  workspaceId: string;
  batchId: number;
  shipmentDate?: string | null;
  sourceKey: string;
  selectedOrderIds: number[];
  includeWarehouseStatuses?: string[];
  createType?: 'regular' | 'archive';
  sentByEmail?: string | null;
  tz?: string;
};

export type MarketplaceIntakeScalevSendResult = {
  batchId: number;
  businessCode: string;
  shipmentDate: string | null;
  createType: 'regular' | 'archive';
  tz: string;
  rowCount: number;
  warningCount: number;
  responseStatus: number;
  responseBody: unknown;
  csvFilename: string;
  sentAt: string;
  reconcile: MarketplaceIntakeScalevReconcileResult | null;
  reconcileError: string | null;
  recordingWarning: string | null;
};

function cleanText(value: unknown): string {
  return String(value ?? '').trim();
}

function normalizeShipmentDate(value: string): string {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new Error('shipmentDate tidak valid. Gunakan format YYYY-MM-DD.');
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function buildProjectionSnapshot(
  projection: ScalevOpsProjectionResult,
  input: MarketplaceIntakeScalevSendInput,
  csvFilename: string,
) {
  return {
    kind: 'marketplace_intake_scalev_projection',
    version: 1,
    builtAt: new Date().toISOString(),
    headers: SCALEV_OPS_CSV_HEADERS,
    csvFilename,
    batch: projection.batch,
    shipmentDate: input.shipmentDate || null,
    includeWarehouseStatuses: input.includeWarehouseStatuses || [],
    createType: input.createType || 'regular',
    tz: input.tz || DEFAULT_SCALEV_UPLOAD_TZ,
    rowCount: projection.rows.length,
    warningCount: projection.warnings.length,
    warnings: projection.warnings,
    rows: projection.rows,
  };
}

function tryParseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

async function loadSenderBatch(workspaceId: string, batchId: number): Promise<SenderBatchRow> {
  const svc = createServiceSupabase();
  const { data, error } = await svc
    .from('marketplace_intake_batches')
    .select('id, source_key, source_label, business_id, business_code, filename')
    .eq('workspace_id', workspaceId)
    .eq('id', batchId)
    .single<SenderBatchRow>();

  if (error) throw error;
  return data;
}

async function loadSenderBusiness(workspaceId: string, businessId: number): Promise<SenderBusinessRow> {
  const svc = createServiceSupabase();
  const { data, error } = await svc
    .from('scalev_webhook_businesses')
    .select('id, business_code, api_key')
    .eq('workspace_id', workspaceId)
    .eq('id', businessId)
    .single<SenderBusinessRow>();

  if (error) throw error;
  if (!cleanText(data?.api_key)) {
    throw new Error(`Business ${data?.business_code || businessId} belum memiliki API key Scalev aktif.`);
  }
  return data;
}

export class MarketplaceDispatchConflict extends Error {}
export class MarketplaceDispatchUncertain extends Error {}

async function reserveOrders(
  input: MarketplaceIntakeScalevSendInput, batch: SenderBatchRow, snapshot: Record<string, unknown>, csv: string,
): Promise<string> {
  const { data, error } = await createServiceSupabase().rpc('claim_marketplace_scalev_dispatch', {
    p_workspace: input.workspaceId, p_batch: batch.id, p_business: batch.business_id,
    p_source: batch.source_key, p_snapshot: snapshot, p_csv: csv,
  });
  if (error?.code === '23505' || error?.message === 'stale_marketplace_selection') {
    throw new MarketplaceDispatchConflict('Daftar berubah atau pesanan sudah diproses. Muat ulang workspace dan periksa ScaleV.');
  }
  if (error || !data || typeof data !== 'string') {
    throw new Error('Tidak dapat memastikan reservasi pesanan. Unggahan tidak dijalankan. Muat ulang workspace.');
  }
  return data;
}

async function recordReceipt(
  input: MarketplaceIntakeScalevSendInput, attempt: string, accepted: boolean, response: unknown,
) {
  const { data, error } = await createServiceSupabase().rpc('finish_marketplace_scalev_dispatch', {
    p_workspace: input.workspaceId, p_batch: input.batchId, p_attempt: attempt,
    p_accepted: accepted, p_response: response,
  });
  if (error || typeof data !== 'boolean') throw new Error('Status lokal pengiriman belum terkonfirmasi.');
  return data;
}

async function logScalevSendSync(input: {
  workspaceId: string;
  batch: SenderBatchRow;
  status: 'success' | 'failed';
  sentByEmail: string | null;
  rowCount: number;
  errorMessage: string | null;
}) {
  const svc = createServiceSupabase();
  const { error } = await svc
    .from('scalev_sync_log')
    .insert({
      workspace_id: input.workspaceId,
      status: input.status,
      sync_type: 'marketplace_intake_scalev_upload',
      business_code: input.batch.business_code,
      orders_fetched: input.rowCount,
      orders_inserted: 0,
      orders_updated: 0,
      uploaded_by: input.sentByEmail,
      filename: input.batch.filename,
      error_message: input.errorMessage,
      completed_at: new Date().toISOString(),
    });

  if (error) throw error;
}

async function uploadScalevOrdersCsv(input: {
  apiKey: string;
  csv: string;
  csvFilename: string;
  createType: 'regular' | 'archive';
  tz: string;
}): Promise<{ status: number; body: unknown }> {
  const formData = new FormData();
  formData.append('create_type', input.createType);
  formData.append('tz', input.tz);
  formData.append(
    'file',
    new Blob([input.csv], { type: 'text/csv;charset=utf-8' }),
    input.csvFilename,
  );

  const response = await fetch(`${SCALEV_API_BASE_URL}/order/upload`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(90_000),
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
    },
    body: formData,
  });

  const rawText = await response.text();
  const body = tryParseJson(rawText);
  if (!response.ok) {
    const errorMessage = typeof body === 'string'
      ? body
      : cleanText((body as any)?.error || (body as any)?.message || rawText);
    throw new Error(`Scalev order/upload gagal (${response.status}): ${errorMessage}`);
  }

  return {
    status: response.status,
    body,
  };
}

export async function sendMarketplaceIntakeBatchToScalev(
  input: MarketplaceIntakeScalevSendInput,
): Promise<MarketplaceIntakeScalevSendResult> {
  const batchId = Number(input.batchId || 0);
  if (!Number.isFinite(batchId) || batchId <= 0) {
    throw new Error('batchId tidak valid.');
  }

  const createType = input.createType || 'regular';
  const tz = cleanText(input.tz) || DEFAULT_SCALEV_UPLOAD_TZ;
  const shipmentDate = cleanText(input.shipmentDate) ? normalizeShipmentDate(String(input.shipmentDate)) : null;
  const includeWarehouseStatuses = Array.from(new Set(
    (input.includeWarehouseStatuses || ['scheduled'])
      .map((status) => cleanText(status))
      .filter(Boolean),
  ));

  const batch = await loadSenderBatch(input.workspaceId, batchId);
  if (!input.sourceKey || (input.sourceKey !== 'all' && input.sourceKey !== batch.source_key)) {
    throw new MarketplaceDispatchConflict('Sumber batch berbeda. Muat ulang workspace sebelum mengirim.');
  }
  if (!input.selectedOrderIds?.length || !input.selectedOrderIds.every(id => Number.isSafeInteger(id) && id > 0)
      || new Set(input.selectedOrderIds).size !== input.selectedOrderIds.length) {
    throw new MarketplaceDispatchConflict('Pilihan pesanan tidak valid. Muat ulang workspace sebelum mengirim.');
  }
  const business = await loadSenderBusiness(input.workspaceId, batch.business_id);
  const projection = await buildScalevOpsProjectionForBatch({
    workspaceId: input.workspaceId,
    batchId,
    shipmentDate,
    includeWarehouseStatuses,
    selectedOrderIds: input.selectedOrderIds,
  });

  if (projection.rows.length === 0) {
    throw new Error('Projection Scalev kosong. Tidak ada row yang siap dikirim untuk batch ini.');
  }
  if (projection.warnings.length > 0) {
    const firstWarning = projection.warnings[0];
    throw new Error(
      `Projection Scalev masih memiliki ${projection.warnings.length} warning. Contoh: ${firstWarning.externalOrderId} - ${firstWarning.message}`,
    );
  }

  const csvFilename = `marketplace-intake-batch-${batchId}${shipmentDate ? `-${shipmentDate}` : ''}.csv`;
  const projectionSnapshot = buildProjectionSnapshot(projection, {
    ...input,
    shipmentDate,
    includeWarehouseStatuses,
    createType,
    tz,
  }, csvFilename);

  const attempt = await reserveOrders(input, batch, projectionSnapshot, projection.csv);
  const sentAt = new Date().toISOString();
  const log = { workspaceId: input.workspaceId, batch, sentByEmail: input.sentByEmail || null,
    rowCount: projection.rows.length };
  let uploadResult: Awaited<ReturnType<typeof uploadScalevOrdersCsv>>;
  try {
    uploadResult = await uploadScalevOrdersCsv({
      apiKey: String(business.api_key), csv: projection.csv, csvFilename, createType, tz,
    });
  } catch {
    // No reliable negative acknowledgement. Even a timeout may follow acceptance.
    const message = 'Hasil unggahan belum pasti. Pesanan ditahan. Periksa ScaleV sebelum mengirim ulang.';
    await Promise.allSettled([
      recordReceipt(input, attempt, false, { error: message }),
      logScalevSendSync({ ...log, status: 'failed', errorMessage: message }),
    ]);
    throw new MarketplaceDispatchUncertain(message);
  }

  // A local write failure cannot undo an accepted upload or permit a retry.
  const [receipt, audit] = await Promise.allSettled([
    recordReceipt(input, attempt, true, uploadResult.body),
    logScalevSendSync({ ...log, status: 'success', errorMessage: null }),
  ]);
  const recordingWarning = receipt.status === 'rejected' || audit.status === 'rejected'
    ? 'ScaleV menerima unggahan, tetapi pencatatan lokal belum lengkap. Jangan kirim ulang.'
    : null;
  let reconcile: MarketplaceIntakeScalevReconcileResult | null = null;
  let reconcileError: string | null = null;
  if (receipt.status === 'fulfilled' && receipt.value) {
    try {
      reconcile = await reconcileMarketplaceIntakeBatchScalevIdentity({
        workspaceId: input.workspaceId, batchId, reconciledByEmail: input.sentByEmail || null,
      });
    } catch (error) {
      reconcileError = error instanceof Error ? error.message : 'Reconcile Scalev ID gagal.';
    }
  } else {
    reconcileError = 'Periksa status batch sebelum menarik ID ScaleV.';
  }

  return {
    batchId, businessCode: business.business_code, shipmentDate, createType, tz,
    rowCount: projection.rows.length, warningCount: projection.warnings.length,
    responseStatus: uploadResult.status, responseBody: uploadResult.body,
    csvFilename, sentAt, reconcile, reconcileError, recordingWarning,
  };
}
