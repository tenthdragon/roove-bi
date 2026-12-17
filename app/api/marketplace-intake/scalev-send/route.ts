import { NextRequest, NextResponse } from 'next/server';
import { requireDashboardRoles } from '@/lib/dashboard-access';
import { limitByIp, rejectMissingDashboardSession, rejectUntrustedOrigin } from '@/lib/request-hardening';
import { createServerSupabase } from '@/lib/supabase-server';
import { MarketplaceDispatchConflict, MarketplaceDispatchUncertain, sendMarketplaceIntakeBatchToScalev } from '@/lib/marketplace-intake-scalev-send';

export const maxDuration = 250;

export async function POST(req: NextRequest) {
  try {
    const originError = rejectUntrustedOrigin(req);
    if (originError) return originError;

    const sessionError = rejectMissingDashboardSession(req);
    if (sessionError) return sessionError;

    const rateLimitError = limitByIp(
      req,
      'marketplace-intake-scalev-send',
      6,
      10 * 60 * 1000,
      'Terlalu banyak pengiriman Marketplace Intake ke Scalev. Coba lagi beberapa menit lagi.',
    );
    if (rateLimitError) return rateLimitError;

    let workspaceId: string;
    try {
      const access = await requireDashboardRoles(['owner'], 'Hanya owner yang bisa mengirim Marketplace Intake ke Scalev.');
      workspaceId = access.workspaceId;
    } catch (error: any) {
      const status = /sesi|login/i.test(error.message || '') ? 401 : 403;
      return NextResponse.json({ error: error.message }, { status });
    }

    const body = await req.json();
    const batchId = Number(body?.batchId || 0);
    const shipmentDate = body?.shipmentDate ? String(body.shipmentDate) : null;
    const includeWarehouseStatuses = Array.isArray(body?.statuses)
      ? body.statuses.map((value: unknown) => String(value || '').trim()).filter(Boolean)
      : undefined;
    const createType = body?.createType === 'archive' ? 'archive' : 'regular';

    if (!Number.isFinite(batchId) || batchId <= 0) {
      return NextResponse.json({ error: 'batchId tidak valid.' }, { status: 400 });
    }

    const authSupabase = await createServerSupabase();
    const {
      data: { user },
    } = await authSupabase.auth.getUser();

    const result = await sendMarketplaceIntakeBatchToScalev({
      workspaceId,
      batchId,
      sourceKey: String(body?.sourceKey ?? '').trim(),
      selectedOrderIds: Array.isArray(body?.orderIds) ? body.orderIds : [],
      shipmentDate,
      includeWarehouseStatuses,
      createType,
      sentByEmail: user?.email || null,
      tz: 'Asia/Jakarta',
    });

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error: any) {
    if (error instanceof MarketplaceDispatchConflict || error instanceof MarketplaceDispatchUncertain) {
      return NextResponse.json({ error: error.message, refresh: true }, { status: 409 });
    }
    console.error('Marketplace intake Scalev send error:', error);
    return NextResponse.json(
      { error: error.message || 'Gagal mengirim batch intake ke Scalev.' },
      { status: 500 },
    );
  }
}
