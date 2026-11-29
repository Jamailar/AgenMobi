import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const bridgeScript = join(dirname(fileURLToPath(import.meta.url)), 'bridge.py');

async function isExecutable(path) {
  try { await access(path, constants.X_OK); return true; } catch { return false; }
}

/** The interpreter named on a console script's shebang line, e.g. a pipx venv's python. */
async function shebangInterpreter(script) {
  let file;
  try {
    file = await open(script, 'r');
    const { buffer, bytesRead } = await file.read(Buffer.alloc(512), 0, 512, 0);
    const first = buffer.subarray(0, bytesRead).toString('utf8').split('\n')[0];
    if (!first.startsWith('#!')) return null;
    const command = first.slice(2).trim().split(/\s+/);
    if (command[0].endsWith('/env')) return null;
    return isAbsolute(command[0]) ? command[0] : null;
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}

function searchPath() {
  const home = homedir();
  const extra = [join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  return [...new Set([...(process.env.PATH || '').split(delimiter).filter(isAbsolute), ...extra])];
}

/** Interpreters that may have pymobiledevice3 installed, most specific first. */
export async function pythonCandidates() {
  const home = homedir();
  const found = [];
  if (process.env.AGENMOBI_PYTHON) found.push(process.env.AGENMOBI_PYTHON);
  for (const dir of searchPath()) {
    const interpreter = await shebangInterpreter(join(dir, 'pymobiledevice3'));
    if (interpreter) found.push(interpreter);
  }
  found.push(join(home, '.local/pipx/venvs/pymobiledevice3/bin/python'),
    join(home, '.local/share/pipx/venvs/pymobiledevice3/bin/python'));
  for (const dir of searchPath()) found.push(join(dir, 'python3'));
  found.push('/usr/bin/python3');
  const unique = [];
  for (const path of found) if (path && !unique.includes(path) && await isExecutable(path)) unique.push(path);
  return unique;
}

/** Runs the bridge in a mode that prints JSON lines; resolves with the parsed lines. */
export function runBridge(python, args, { timeoutMs = 20_000 } = {}) {
  return new Promise(resolve => {
    const child = spawn(python, [bridgeScript, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONUNBUFFERED: '1' } });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', chunk => { if (out.length < 65536) out += chunk; });
    child.stderr.on('data', chunk => { if (err.length < 65536) err += chunk; });
    child.on('error', error => { clearTimeout(timer); resolve({ code: -1, lines: [], stderr: error.message }); });
    child.on('close', code => {
      clearTimeout(timer);
      const lines = out.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
      resolve({ code, lines, stderr: err.trim() });
    });
  });
}

/**
 * Finds a Python that can import a pymobiledevice3 new enough for iOS 27 screen streaming.
 * Returns { python, version } or { error, code } describing what the user should install.
 */
export async function findIosPython() {
  let outdated;
  for (const python of await pythonCandidates()) {
    const { lines } = await runBridge(python, ['probe'], { timeoutMs: 15_000 });
    const probe = lines.find(line => line.event === 'probe');
    if (probe?.ok) return { python, version: probe.version };
    if (probe?.code === 'PYMOBILEDEVICE3_OUTDATED') outdated ||= { python, version: probe.version };
  }
  if (outdated) {
    return { code: 'PYMOBILEDEVICE3_OUTDATED',
      error: `pymobiledevice3 ${outdated.version || ''} 版本过旧，请运行 pipx upgrade pymobiledevice3`.replace('  ', ' ') };
  }
  return { code: 'PYMOBILEDEVICE3_MISSING', error: '未找到 pymobiledevice3。连接 iPhone 需要先运行 pipx install pymobiledevice3' };
}
