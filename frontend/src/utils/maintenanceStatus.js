export function parseMaintenance(payload) {
  const status = payload?.status && typeof payload.status === 'object'
    ? payload.status
    : payload?.maintenance && typeof payload.maintenance === 'object' ? payload.maintenance : payload;
  const enabled = status?.enabled ?? status?.maintenance;
  return typeof enabled === 'boolean'
    ? { ...status, enabled, message: typeof status.message === 'string' ? status.message : '' }
    : null;
}
