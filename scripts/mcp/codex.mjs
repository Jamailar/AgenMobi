import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

// Use the configured MCP client, including its OAuth refresh logic. No model
// turn is submitted. Never log its configuration, notifications or raw errors.
const executable = process.env.CODEX_BIN || 'codex';
const fail = message => Object.assign(new Error(message), { safe: true });
export function mediaEndpoint(transport) {
  if (transport?.type === 'stdio') return null;
  if (transport?.type === 'streamable_http') {
    const url = URL.parse(transport.url);
    if (url && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/mcp' &&
        (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))) {
      return url.origin + '/mcp/media';
    }
  }
  throw fail('Use an AgenMobi HTTPS /mcp endpoint, a loopback /mcp endpoint or local stdio.');
}

async function configuredEndpoint(server) {
  if (!/^[\w][\w.-]*$/.test(server)) throw fail('Invalid Codex MCP server name.');
  let config;
  try {
    const { stdout } = await promisify(execFile)(executable, ['mcp', 'get', server, '--json'], { timeout: 15_000, windowsHide: true });
    config = JSON.parse(stdout);
  } catch { throw fail('Check the Codex CLI installation and MCP server name. Set CODEX_BIN to a native executable if necessary.'); }
  if (config.name !== server || !config.enabled) throw fail('Enable this MCP server in Codex first.');
  return mediaEndpoint(config.transport);
}

function appServer() {
  const child = spawn(executable, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let next = 0;
  let closed = false;
  function stop() {
    if (closed) return;
    closed = true;
    for (const done of pending.values()) done();
    lines.close();
    child.stdin.end();
    if (child.exitCode == null) child.kill();
  }
  child.once('error', stop).once('exit', stop);
  child.stdin.on('error', stop);
  lines.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!message.method) pending.get(message.id)?.(message);
  });
  function write(message) { child.stdin.write(JSON.stringify(message) + '\n'); }
  function rpc(method, params) {
    if (closed) throw fail('Codex app-server stopped unexpectedly.');
    return new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => { pending.delete(id); reject(fail(method + ' timed out.')); }, 60_000);
      pending.set(id, message => {
        clearTimeout(timer);
        pending.delete(id);
        if (!message || message.error) reject(fail('Codex ' + method + ' failed. Check the CLI version and MCP connection.'));
        else resolve(message.result);
      });
      write({ id, method, params });
    });
  }
  return { stop, rpc, write };
}

export async function withCodex(server, operation) {
  const endpoint = await configuredEndpoint(server);
  const { rpc, write, stop } = appServer();
  try {
    await rpc('initialize', { clientInfo: { name: 'agenmobi-media', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    write({ method: 'initialized' });
    const { thread } = await rpc('thread/start', { ephemeral: true, cwd: process.cwd(), sandbox: 'read-only', approvalPolicy: 'never' });
    const threadId = thread.id;
    for (let attempt = 0; attempt < 30; attempt++) {
      const { data } = await rpc('mcpServerStatus/list', { threadId, serverName: server, detail: 'toolsAndAuthOnly' });
      const tools = data.find(s => s.name === server)?.tools;
      if (tools?.list_devices) {
        async function call(tool, args = {}) {
          if (!Object.hasOwn(tools, tool)) throw fail('Missing ' + tool + '. Check the server version and media permission.');
          const result = await rpc('mcpServer/tool/call', { threadId, server, tool, arguments: args })
            .catch(error => { error.transport = true; throw error; });
          let value;
          try { value = JSON.parse(result.content[0].text); } catch { throw fail('Unexpected MCP response to ' + tool + '.'); }
          if (result.isError) {
            const code = /^[A-Z_]{2,40}$/.test(value?.code) ? value.code : 'MCP_ERROR';
            throw fail(tool + ' failed (' + code + ').');
          }
          return value;
        }
        return await operation({ endpoint, tools, call });
      }
      await wait(500);
    }
    throw fail('No AgenMobi tools available. Check MCP login, connectivity and server name.');
  } finally { stop(); }
}
