import { NextRequest, NextResponse } from 'next/server';
import { limitByIp } from '@/lib/request-hardening';
import { getBusinessName, resolveBusinessFromSignature, resolveTransferredOrderRoute } from '@/lib/scalev-webhook/authentication';
import { handleOrderCreated, handleOrderUpdated } from '@/lib/scalev-webhook/order-upsert';
import { handleOrderDeleted } from '@/lib/scalev-webhook/deletion';
import { handleStatusChanged } from '@/lib/scalev-webhook/status';
import { handleEPaymentCreated, handlePaymentStatusChanged } from '@/lib/scalev-webhook/payment';

export const maxDuration = 60;

// ── POST handler ──
export async function POST(req: NextRequest) {
  try {
    const rateLimitError = limitByIp(
      req,
      'scalev-webhook',
      1200,
      60 * 1000,
      'Too many webhook requests.',
    );
    if (rateLimitError) return rateLimitError;

    // Validate required env vars early
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      console.error('[scalev-webhook] Missing SUPABASE env vars');
      return NextResponse.json({ error: 'Server misconfigured: missing Supabase env vars' }, { status: 500 });
    }

    const rawBody = await req.text();
    const signature = req.headers.get('x-scalev-hmac-sha256');

    // Verify signature and resolve which business sent this webhook
    // (reads tenant integration records from DB with an in-memory cache)
    const matched = await resolveBusinessFromSignature(rawBody, signature);
    if (!matched) {
      console.error('[scalev-webhook] invalid signature — no matching business secret');
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
    }

    const {
      code: businessCode,
      id: businessId,
      workspaceId,
      taxRateName,
    } = matched;
    const businessName = getBusinessName(businessId, workspaceId, businessCode);
    console.log(`[scalev-webhook] Verified request from ${businessName} (${businessCode})`);

    let body: any;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
    }

    const { event, data } = body;

    // Handle test event
    if (event === 'business.test_event') {
      console.log(`[scalev-webhook][${businessCode}] test event received`);
      return NextResponse.json({ ok: true, business_code: businessCode, message: 'Test event received' });
    }

    const transferredRoute = await resolveTransferredOrderRoute({
      sourceWorkspaceId: workspaceId,
      sourceBusinessCode: businessCode,
      orderId: data?.order_id,
    });
    const routedBusinessCode = transferredRoute?.targetBusinessCode || businessCode;
    const routedWorkspaceId = transferredRoute?.targetWorkspaceId || workspaceId;

    if (transferredRoute) {
      console.log(
        `[scalev-webhook][${businessCode}] routing transferred order ${data?.order_id} to ${routedBusinessCode} in workspace ${routedWorkspaceId}`,
      );
    }

    // Route to appropriate handler — all handlers now receive businessCode + businessId
    switch (event) {
      case 'order.created':
        return handleOrderCreated(
          data,
          routedBusinessCode,
          businessId,
          routedWorkspaceId,
          taxRateName,
        );

      case 'order.updated':
        return handleOrderUpdated(
          data,
          routedBusinessCode,
          businessId,
          routedWorkspaceId,
          taxRateName,
        );

      case 'order.deleted':
        return handleOrderDeleted(
          data,
          routedBusinessCode,
          businessId,
          routedWorkspaceId,
        );

      case 'order.status_changed':
        return handleStatusChanged(
          data,
          routedBusinessCode,
          businessId,
          routedWorkspaceId,
          taxRateName,
        );

      case 'order.payment_status_changed':
        return handlePaymentStatusChanged(
          data,
          routedBusinessCode,
          businessId,
          routedWorkspaceId,
        );

      case 'order.e_payment_created':
        return handleEPaymentCreated(
          data,
          routedBusinessCode,
          businessId,
          routedWorkspaceId,
        );

      default:
        console.log(`[scalev-webhook][${businessCode}] unhandled event: ${event}`);
        return NextResponse.json({ ok: true, skipped: true, business_code: businessCode, event });
    }
  } catch (err: any) {
    console.error('[scalev-webhook] Unhandled error:', err);
    return NextResponse.json(
      { error: err.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
