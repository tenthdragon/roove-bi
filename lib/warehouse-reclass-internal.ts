// Trusted server callers only. Telegram callbacks enter through the verified webhook.
import 'server-only';
import { createServiceSupabase } from './supabase-server';
import { notifyDirekturs } from './warehouse-notifications';

type TelegramWarehouseActor = {
  id: string;
  role: string;
  displayName: string;
};

async function resolveTelegramWarehouseActorOrThrow(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  telegramChatId: string,
  permissionKey: string,
): Promise<TelegramWarehouseActor> {
  const { data: profiles, error: profileErr } = await svc
    .from('profiles')
    .select('id, role, full_name, email')
    .eq('telegram_chat_id', telegramChatId)
    .neq('role', 'pending')
    .limit(2);
  if (profileErr) throw profileErr;

  if (!profiles || profiles.length === 0) {
    throw new Error('Chat Telegram ini belum terhubung ke akun dashboard yang berhak approve.');
  }
  if (profiles.length > 1) {
    throw new Error('Telegram chat ini terhubung ke lebih dari satu akun. Hubungi admin untuk merapikan mapping.');
  }

  const profile = profiles[0];
  const { data: membership, error: membershipError } = await svc
    .from('workspace_memberships')
    .select('role')
    .eq('workspace_id', workspaceId)
    .eq('user_id', profile.id)
    .eq('status', 'active')
    .maybeSingle();
  if (membershipError) throw membershipError;
  if (!membership) {
    throw new Error('Akun Telegram ini bukan anggota workspace terkait.');
  }

  if (membership.role !== 'workspace_owner') {
    const { data: permissions, error: permissionErr } = await svc
      .from('workspace_role_permissions')
      .select('permission_key')
      .eq('workspace_id', workspaceId)
      .eq('role', membership.role)
      .eq('permission_key', permissionKey)
      .limit(1);
    if (permissionErr) throw permissionErr;
    if (!permissions || permissions.length === 0) {
      throw new Error('Akun Telegram ini tidak memiliki izin approve reklasifikasi.');
    }
  }

  return {
    id: profile.id,
    role: membership.role,
    displayName: profile.full_name || profile.email || 'Unknown',
  };
}

export async function approveStockReclassRequestAsActor(
  requestId: number,
  actor: { id: string; displayName: string },
  workspaceId: string,
) {
  if (!workspaceId) throw new Error('Workspace reklasifikasi wajib ditentukan.');
  const { data, error } = await createServiceSupabase().rpc('warehouse_apply_reclassification', {
    p_workspace_id: workspaceId, p_request_id: requestId, p_actor_id: actor.id,
  });
  if (error) throw new Error(error.message);
  if (!data?.referenceId) throw new Error('Hasil reklasifikasi tidak tersedia.');

  const time = new Date(data.appliedAt).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  await notifyDirekturs(workspaceId,
    `✅ <b>Reklasifikasi Stock Applied</b>\n` +
    `Request ID: ${requestId}\n` +
    `Dari: ${data.sourceName} (${data.sourceCategory})\n` +
    `Ke: ${data.targetName} (${data.targetCategory})\n` +
    `Qty: ${Number(data.quantity || 0).toLocaleString('id-ID')}\n` +
    `Ref Ledger: ${data.referenceId}\n` +
    `Oleh: ${actor.displayName}\n` +
    `Waktu: ${time}`
  );

  return { requestId, referenceId: data.referenceId };
}

export async function rejectStockReclassRequestAsActor(
  requestId: number,
  actor: { id: string; displayName: string },
  rejectionReason?: string | null,
  workspaceId?: string,
) {
  const svc = createServiceSupabase();
  if (!workspaceId) throw new Error('Workspace reklasifikasi wajib ditentukan.');
  const nowIso = new Date().toISOString();
  const normalizedReason = rejectionReason?.trim() || null;
  const { data, error } = await svc
    .from('warehouse_stock_reclass_requests')
    .update({
      status: 'rejected',
      rejected_by: actor.id,
      rejected_at: nowIso,
      rejection_reason: normalizedReason,
      updated_at: nowIso,
    })
    .eq('id', requestId)
    .eq('workspace_id', workspaceId)
    .eq('status', 'requested')
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('Request reklasifikasi ini tidak bisa ditolak.');

  const time = new Date(nowIso).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  await notifyDirekturs(workspaceId,
    `❌ <b>Reklasifikasi Stock Rejected</b>\n` +
    `Request ID: ${requestId}\n` +
    `Alasan reject: ${normalizedReason || '-'}\n` +
    `Oleh: ${actor.displayName}\n` +
    `Waktu: ${time}`
  );

  return { requestId };
}

export async function approveStockReclassRequestViaTelegram(workspaceId: string, requestId: number, telegramChatId: string) {
  const svc = createServiceSupabase();
  const actor = await resolveTelegramWarehouseActorOrThrow(svc, workspaceId, telegramChatId, 'wh:reclass_approve');
  const result = await approveStockReclassRequestAsActor(requestId, actor, workspaceId);
  return {
    ...result,
    actorName: actor.displayName,
  };
}

export async function rejectStockReclassRequestViaTelegram(workspaceId: string, requestId: number, telegramChatId: string) {
  const svc = createServiceSupabase();
  const actor = await resolveTelegramWarehouseActorOrThrow(svc, workspaceId, telegramChatId, 'wh:reclass_approve');
  const reason = `Rejected via Telegram oleh ${actor.displayName}`;
  const result = await rejectStockReclassRequestAsActor(requestId, actor, reason, workspaceId);
  return {
    ...result,
    actorName: actor.displayName,
    rejectionReason: reason,
  };
}
