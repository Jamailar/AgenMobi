// Also invoked by NSIS for the generated uninstaller. The external signing
// script must verify the signature and timestamp before returning success.
import { execFile } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

export const signer = process.env.AGENMOBI_WINDOWS_SIGNER;
export async function signWindows(file) {
  if (!signer || !isAbsolute(signer)) throw new Error('Set AGENMOBI_WINDOWS_SIGNER to an absolute Node script path');
  await promisify(execFile)(process.execPath, [signer, resolve(file)], { windowsHide: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await signWindows(process.argv[2]);
}
