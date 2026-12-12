// Finds devices on the home network so nobody has to type a MAC address.
// Works when Hassala runs on the same network (same Wi-Fi/LAN) as his devices:
// the computer's own neighbour table already maps every IP it talked to onto a MAC.
import os from 'node:os';
import fs from 'node:fs';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';

let vendors;
function vendor(mac) {
  try {
    vendors ??= createRequire(import.meta.url)('oui-data');
    return (vendors[mac.replace(/:/g, '').slice(0, 6).toUpperCase()] || '').split('\n')[0];
  } catch { return ''; }
}

const normalize = (mac) => mac.toLowerCase().split(/[:-]/).map((p) => p.padStart(2, '0')).join(':');
/** Phones often invent a random "private" address per Wi-Fi; it has this bit set. */
export const isRandomMac = (mac) => '26ae'.includes(normalize(mac)[1]);

function neighbours() {
  return new Promise((resolve) => {
    const parse = (text, re) => [...text.matchAll(re)].map((m) => ({ ip: m[1], mac: normalize(m[2]) }));
    if (fs.existsSync('/proc/net/arp')) {
      return resolve(parse(fs.readFileSync('/proc/net/arp', 'utf8'), /^(\d+\.\d+\.\d+\.\d+)\s+\S+\s+0x[^0]\S*\s+([0-9a-f:]{17})/gim));
    }
    // macOS and Windows
    execFile('arp', ['-a'], { timeout: 5000 }, (err, out) =>
      resolve(err ? [] : parse(out, /\(?(\d+\.\d+\.\d+\.\d+)\)?\s+(?:at\s+)?([0-9a-f]{1,2}(?:[:-][0-9a-f]{1,2}){5})/gi)));
  });
}

/** Poke every address on the local network so the computer learns who is there. Needs no special rights. */
async function wake() {
  const socket = dgram.createSocket('udp4');
  socket.on('error', () => {});
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const ip = i.address.split('.').map(Number), mask = i.netmask.split('.').map(Number);
      const base = ip.map((b, n) => b & mask[n]);
      const size = mask.reduce((s, b) => s * (256 - b), 1);
      if (size > 1024) continue; // only ordinary home-sized networks
      for (let n = 1; n < size - 1; n++) {
        const addr = [base[0], base[1], base[2] + (n >> 8), base[3] + (n & 255)].join('.');
        socket.send('', 9, addr, () => {});
      }
    }
  }
  await new Promise((r) => setTimeout(r, 1500));
  socket.close();
}

const describe = async (d) => ({
  ...d, vendor: vendor(d.mac), random: isRandomMac(d.mac),
  name: await dns.reverse(d.ip).then((n) => n[0]?.split('.')[0] || '', () => ''),
});

/** Every device currently visible on the home network. */
export async function scan() {
  await wake();
  const seen = new Map();
  for (const d of await neighbours()) if (d.mac !== 'ff:ff:ff:ff:ff:ff' && d.mac !== '00:00:00:00:00:00') seen.set(d.mac, d);
  return Promise.all([...seen.values()].map(describe));
}

/** The device that is making this request ("add the device I'm holding"). */
export async function whoIs(ip) {
  ip = ip.replace(/^::ffff:/, '');
  const d = (await neighbours()).find((n) => n.ip === ip);
  return d ? describe(d) : null;
}
