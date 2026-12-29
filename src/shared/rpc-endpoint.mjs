// Unix sockets are private by filesystem permissions. Windows pipe names can
// be enumerated, so the profile file also carries a per-launch capability.
export function parseEndpoint(value, platform = process.platform) {
  const text = value.trim();
  if (platform !== 'win32') {
    if (!text.startsWith('/') || text.length > 103 || text.includes('\0')) throw new Error('Invalid socket path');
    return { path: text };
  }
  const { path, ticket } = JSON.parse(text);
  if (typeof path !== 'string' || !/^\\\\\.\\pipe\\agenmobi-[a-f0-9-]{36}$/.test(path) ||
      typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) throw new Error('Invalid local pipe');
  return { path, ticket };
}
