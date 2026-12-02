/**
 * Monotonic clock expressed in epoch-ms. Date.now() can jump backwards (NTP /
 * WSL clock sync), which corrupted the token bucket and message ages.
 */
export const nowMs = (): number => performance.timeOrigin + performance.now();
