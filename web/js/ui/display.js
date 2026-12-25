// Nu deschidem o cerere de permisiune doar pentru a ține ecranul aprins.
export async function requestScreenWakeLock(nav) {
  if (!nav.wakeLock || !nav.permissions?.query) return null;
  try {
    const permission = await nav.permissions.query({ name: 'screen-wake-lock' });
    if (permission.state === 'granted') return await nav.wakeLock.request('screen');
  } catch {
    // Unele browsere nu cunosc această permisiune sau refuză în modul economic.
  }
  return null;
}
