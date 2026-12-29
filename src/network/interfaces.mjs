import { isIPv4 } from 'node:net';
import os from 'node:os';

const ipv4 = ip => ip.split('.').reduce((a, octet) => (a << 8) | Number(octet), 0);
const privateIp = ip => isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
const tailnetIp = ip => isIPv4(ip) && (ipv4(ip) & 0xffc00000) === ipv4('100.64.0.0');

// Windows may fail to enumerate adapters during startup or a network change.
// Keep loopback usable, reject LAN peers and retry on the next refresh.
function currentInterfaces() {
  try { return os.networkInterfaces(); } catch { return {}; }
}

export function localPeer(remote, local, interfaces) {
  if (local === '127.0.0.1') return remote === local;
  if (!isIPv4(remote) || !isIPv4(local)) return false;
  return Object.entries(interfaces ?? currentInterfaces()).some(([name, list]) => list?.some(({ address, netmask, internal }) => {
    if (internal || address !== local || !isIPv4(address)) return false;
    if (/^(?:tailscale(?:0| \d+)?|utun\d+)$/i.test(name) && tailnetIp(local)) return tailnetIp(remote);
    // Windows exposes localized adapter display names. Exclude virtual bridges and tunnels.
    const lan = /^(?:(?:wl|en|eth)[a-z0-9]+|Ethernet|Wi-Fi|WLAN|以太网|本地连接|无线网络连接|无线局域网)(?:[ -]\d+)?$/i;
    return lan.test(name) && privateIp(local) && privateIp(remote) && isIPv4(netmask) && netmask !== '0.0.0.0' &&
      (ipv4(local) & ipv4(netmask)) === (ipv4(remote) & ipv4(netmask));
  }));
}

export function privateAddresses(interfaces = currentInterfaces()) {
  const values = Object.values(interfaces).flat().filter(item => item && !item.internal &&
    localPeer(item.address, item.address, interfaces)).map(item => item.address);
  return [...new Set(values)].sort();
}

// Reject DNS rebinding, cross-site WebSockets and cross-site form POSTs, even on a trusted LAN.
export function allowedRequest(req, requireOrigin = false) {
  const { localAddress, localPort, remoteAddress, encrypted } = req.socket;
  if (!encrypted && localAddress !== '127.0.0.1') return false;
  if (!localPeer(remoteAddress, localAddress)) return false;
  const host = req.headers.host;
  if (host !== localAddress + ':' + localPort && !(localAddress === '127.0.0.1' && host === 'localhost:' + localPort)) return false;
  const origin = (encrypted ? 'https://' : 'http://') + host;
  return req.headers.origin === origin || (!requireOrigin && !req.headers.origin);
}

export function wirelessAddress(address, interfaces = currentInterfaces()) {
  const [ip, port, extra] = address.split(':');
  return extra === undefined && privateIp(ip) && /^\d{4,5}$/.test(port) && +port >= 1024 && +port <= 65535 &&
    Object.values(interfaces).flat().some(item => item && privateIp(item.address) && item.address !== ip &&
      localPeer(ip, item.address, interfaces));
}
