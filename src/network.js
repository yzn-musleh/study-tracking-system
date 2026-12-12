// Network layer: one job, block or open the kid's devices.
// The platform only ever asks for a desired state ("open" or "blocked");
// sync() applies it through the configured adapter and retries until it sticks.
import { all, setting, setSetting, now } from './db.js';

const adapters = {
  // No real router yet: just records the state so the rest of the system works.
  async simulated() {},

  // Generic hook for OpenWrt, a Pi, Home Assistant, anything scriptable.
  // POSTs { action: "block" | "unblock", devices: [{ name, mac }] }.
  async webhook(action, devices) {
    const res = await fetch(process.env.NETWORK_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, devices }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`webhook answered ${res.status}`);
  },

  // Firewalla MSP API. Create ONE block rule in the Firewalla app that targets
  // his devices (or his device group), then give its id here. Blocking = resume
  // that rule, opening = pause it. Not yet tested against real hardware.
  async firewalla(action) {
    const { FIREWALLA_MSP_DOMAIN: domain, FIREWALLA_TOKEN: token, FIREWALLA_RULE_ID: rule } = process.env;
    const verb = action === 'block' ? 'resume' : 'pause';
    const res = await fetch(`https://${domain}/v2/rules/${rule}/${verb}`, {
      method: 'POST',
      headers: { authorization: `Token ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Firewalla answered ${res.status}`);
  },
};

export const adapterName = () => (adapters[process.env.NETWORK_ADAPTER] ? process.env.NETWORK_ADAPTER : 'simulated');

let applied = null; // unknown at boot, so the first sync always pushes the state
let busy = false;

export async function sync(desired) {
  if (busy || applied === desired) return;
  busy = true;
  try {
    await adapters[adapterName()](desired === 'blocked' ? 'block' : 'unblock', all('SELECT name, mac FROM devices'));
    applied = desired;
    setSetting('net', { state: desired, error: null, at: now() });
    console.log(`[network] devices ${desired} (${adapterName()})`);
  } catch (err) {
    // Left un-applied on purpose: the next tick tries again.
    setSetting('net', { state: applied, error: String(err.message || err), at: now() });
    console.error('[network] failed:', err.message || err);
  } finally {
    busy = false;
  }
}

/** Device list changed: push the current state again so new devices are covered. */
export const reset = () => { applied = null; };

export const status = () => ({ adapter: adapterName(), ...(setting('net') || { state: null, error: null }) });
