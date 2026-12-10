import type { AccessibleWorkspace, WorkspaceBootstrap } from './workspaces';

export type DashboardProfile = {
  role: string;
  full_name?: string | null;
  email?: string | null;
  theme_preference?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalText(value: unknown) {
  return typeof value === 'string' || value === null ? value : undefined;
}

export function readDashboardProfile(value: unknown): DashboardProfile | null {
  if (!isRecord(value) || typeof value.role !== 'string' || !value.role) return null;
  return {
    role: value.role,
    full_name: optionalText(value.full_name),
    email: optionalText(value.email),
    // An absent theme column still means use the browser preference.
    ...('theme_preference' in value ? { theme_preference: value.theme_preference } : {}),
  };
}

function readAccessibleWorkspace(value: unknown): AccessibleWorkspace | null {
  if (!isRecord(value)) return null;
  const { id, slug, name, status, settings, membershipRole, isDefault } = value;
  if (
    typeof id !== 'string' || !id
    || typeof slug !== 'string' || typeof name !== 'string'
    || (status !== 'active' && status !== 'provisioning' && status !== 'suspended')
    || typeof membershipRole !== 'string' || typeof isDefault !== 'boolean'
  ) return null;
  return { id, slug, name, status, settings: isRecord(settings) ? settings : {}, membershipRole, isDefault };
}

export function readWorkspaceBootstrap(value: unknown): WorkspaceBootstrap | null {
  if (!isRecord(value)) return null;
  const { workspaces: workspaceRows, isPlatformOwner } = value;
  const activeWorkspace = readAccessibleWorkspace(value.activeWorkspace);
  if (
    activeWorkspace?.status !== 'active'
    || !Array.isArray(workspaceRows)
    || typeof isPlatformOwner !== 'boolean'
  ) return null;

  const workspaces: AccessibleWorkspace[] = [];
  for (const row of workspaceRows) {
    const workspace = readAccessibleWorkspace(row);
    if (!workspace) return null;
    workspaces.push(workspace);
  }
  if (!workspaces.some((workspace) => workspace.id === activeWorkspace.id)) return null;

  return { activeWorkspace, workspaces, isPlatformOwner };
}

export function readBootstrapError(value: unknown): string | null {
  return isRecord(value) && typeof value.error === 'string' ? value.error : null;
}

export function readDashboardBootstrap(value: unknown) {
  const payload = isRecord(value) ? value : {};
  const permissions = payload.permissions;
  return {
    profile: readDashboardProfile(payload.profile),
    workspaceBootstrap: readWorkspaceBootstrap(payload.workspaceBootstrap),
    permissions: Array.isArray(permissions) && permissions.every((key): key is string => typeof key === 'string')
      ? permissions
      : null,
    manualAdSpendEnabled: payload.manualAdSpendEnabled === true,
    error: readBootstrapError(payload),
  };
}
