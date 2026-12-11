// Server-side notification helpers shared by movement and reclassification flows.
// No 'use server' directive: these helpers are not client-callable actions.
import { createServerSupabase, createServiceSupabase } from './supabase-server';
import { sendTelegramToChat } from './telegram';

export async function getCurrentUserName(): Promise<string> {
  try {
    const supabase = await createServerSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return 'System';
    const svc = createServiceSupabase();
    const { data } = await svc.from('profiles').select('full_name, email').eq('id', user.id).single();
    return data?.full_name || data?.email || 'Unknown';
  } catch {
    return 'System';
  }
}

export async function notifyDirekturs(workspaceId: string, message: string) {
  try {
    const svc = createServiceSupabase();
    const { data: memberships } = await svc
      .from('workspace_memberships')
      .select('user_id')
      .eq('workspace_id', workspaceId)
      .eq('status', 'active')
      .in('role', ['direktur_ops', 'direktur_operasional']);
    const userIds = (memberships || []).map((membership) => membership.user_id);
    if (userIds.length === 0) return;
    const { data: direkturs } = await svc
      .from('profiles')
      .select('telegram_chat_id')
      .in('id', userIds)
      .not('telegram_chat_id', 'is', null);

    if (direkturs && direkturs.length > 0) {
      await Promise.allSettled(
        direkturs.map(d => sendTelegramToChat(workspaceId, d.telegram_chat_id, message))
      );
    }
  } catch (e) {
    console.warn('[warehouse] telegram notify failed:', e);
  }
}

export async function notifyDirektursWithMarkup(workspaceId: string, message: string, replyMarkup?: any) {
  try {
    const svc = createServiceSupabase();
    const { data: memberships } = await svc
      .from('workspace_memberships')
      .select('user_id')
      .eq('workspace_id', workspaceId)
      .eq('status', 'active')
      .in('role', ['direktur_ops', 'direktur_operasional']);
    const userIds = (memberships || []).map((membership) => membership.user_id);
    if (userIds.length === 0) return;
    const { data: direkturs } = await svc
      .from('profiles')
      .select('telegram_chat_id')
      .in('id', userIds)
      .not('telegram_chat_id', 'is', null);

    if (direkturs && direkturs.length > 0) {
      await Promise.allSettled(
        direkturs.map(d => sendTelegramToChat(workspaceId, d.telegram_chat_id, message, { replyMarkup }))
      );
    }
  } catch (e) {
    console.warn('[warehouse] telegram notify failed:', e);
  }
}

export function formatNotification(type: string, productName: string, qty: number, gudang: string, userName: string, extra?: string): string {
  const icon = type === 'Stock Masuk' ? '\u{1F4E6}' : type === 'Transfer' ? '\u{1F500}' : type === 'Dispose' ? '\u{1F5D1}' : '\u{1F4E4}';
  const time = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  let msg = `${icon} <b>${type}</b>\nProduk: ${productName}\nQty: ${qty > 0 ? '+' : ''}${qty.toLocaleString('id-ID')}\n`;
  if (extra) msg += `${extra}\n`;
  msg += `Oleh: ${userName}\nWaktu: ${time}`;
  return msg;
}
