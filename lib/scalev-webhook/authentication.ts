import { CACHE_TTL_MS, getServiceSupabase } from '@/lib/scalev-webhook/database';
import crypto from 'crypto';

type TransferredOrderRoute = {
  targetWorkspaceId: string;
  targetBusinessCode: string;
};

export async function resolveTransferredOrderRoute(args: {
  sourceWorkspaceId: string;
  sourceBusinessCode: string;
  orderId: string | null | undefined;
}): Promise<TransferredOrderRoute | null> {
  const orderId = String(args.orderId || '').trim();
  if (!orderId) return null;

  const svc = getServiceSupabase();
  const { data, error } = await svc
    .from('scalev_order_workspace_transfers')
    .select('target_workspace_id, target_business_code')
    .eq('source_workspace_id', args.sourceWorkspaceId)
    .eq('source_business_code', args.sourceBusinessCode)
    .eq('order_id', orderId)
    .eq('is_active', true)
    .maybeSingle();

  if (error) {
    throw new Error(`Transferred-order route lookup failed: ${error.message}`);
  }
  if (!data) return null;

  return {
    targetWorkspaceId: String(data.target_workspace_id),
    targetBusinessCode: String(data.target_business_code),
  };
}

// ── Multi-business secret configuration ──
// Primary: read from DB table `scalev_webhook_businesses`
// DB secrets are cached in memory for 60 seconds to avoid DB hits on every webhook
type BusinessSecret = {
  id: number;
  workspaceId: string;
  code: string;
  name: string;
  secret: string;
  taxRateName: string;
};

let cachedSecrets: BusinessSecret[] | null = null;

let cacheExpiry = 0;

// 60 seconds
let cachedSecretsPromise: Promise<BusinessSecret[]> | null = null;

async function getBusinessSecretsFromDB(): Promise<BusinessSecret[]> {
  try {
    const svc = getServiceSupabase();
    const { data, error } = await svc
      .from('scalev_webhook_businesses')
      .select('id, workspace_id, business_code, business_name, webhook_secret, tax_rate_name')
      .eq('is_active', true);

    if (error || !data || data.length === 0) return [];

    return data.map((row: any) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      code: row.business_code,
      name: row.business_name,
      secret: row.webhook_secret,
      taxRateName: row.tax_rate_name || 'PPN',
    }));
  } catch {
    return [];
  }
}

async function getBusinessSecrets(): Promise<BusinessSecret[]> {
  // Return cached if still valid
  if (cachedSecrets && Date.now() < cacheExpiry) {
    return cachedSecrets;
  }
  if (cachedSecretsPromise) return cachedSecretsPromise;

  cachedSecretsPromise = (async () => {
    // Try DB first
    const dbSecrets = await getBusinessSecretsFromDB();
    if (dbSecrets.length > 0) {
      cachedSecrets = dbSecrets;
      cacheExpiry = Date.now() + CACHE_TTL_MS;
      return dbSecrets;
    }

    return [];
  })().finally(() => {
    cachedSecretsPromise = null;
  });

  return cachedSecretsPromise;
}

// ── Verify HMAC-SHA256 signature and resolve business ──
function verifyHmac(rawBody: string, signature: string, secret: string): boolean {
  const calculated = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('base64');

  try {
    return crypto.timingSafeEqual(
      Buffer.from(calculated),
      Buffer.from(signature),
    );
  } catch {
    return false;
  }
}

/**
 * Try each business secret to verify the signature.
 * Returns the business code and id if a match is found, null otherwise.
 */
export async function resolveBusinessFromSignature(
  rawBody: string,
  signature: string | null,
): Promise<{
  code: string;
  id: number;
  workspaceId: string;
  taxRateName: string;
} | null> {
  if (!signature) return null;

  const secrets = await getBusinessSecrets();
  if (secrets.length === 0) return null;

  for (const { id, workspaceId, code, secret, taxRateName } of secrets) {
    if (verifyHmac(rawBody, signature, secret)) {
      return { code, id, workspaceId, taxRateName };
    }
  }

  return null;
}

/** Get business display name from cached secrets */
export function getBusinessName(id: number, workspaceId: string, code: string): string {
  if (!cachedSecrets) return code;
  const found = cachedSecrets.find((secret) => (
    secret.id === id && secret.workspaceId === workspaceId
  ));
  return found?.name || code;
}
