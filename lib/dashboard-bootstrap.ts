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

function isAccessibleWorkspace(value: unknown): value is AccessibleWorkspace {
  return isRecord(value)
    && typeof value.id === 'string'
    && value.id.length > 0
    && typeof value.slug === 'string'
    && typeof value.name === 'string'
    && (value.status === 'active' || value.status === 'provisioning' || value.status === 'suspended')
    && isRecord(value.settings)
    && typeof value.membershipRole === 'string'
    && typeof value.isDefault === 'boolean';
}

export function readWorkspaceBootstrap(value: unknown): WorkspaceBootstrap | null {
  if (!isRecord(value)) return null;
  const { activeWorkspace, workspaces, isPlatformOwner } = value;
  if (
    !isAccessibleWorkspace(activeWorkspace) || activeWorkspace.status !== 'active'
    || !Array.isArray(workspaces) || !workspaces.every(isAccessibleWorkspace)
    || !workspaces.some((workspace) => workspace.id === activeWorkspace.id)
    || typeof isPlatformOwner !== 'boolean'
  ) return null;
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
