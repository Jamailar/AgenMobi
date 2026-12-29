import { join } from 'node:path';
import { z } from 'zod';
import { desktopPorts } from '../network/ports.mjs';
import { issueCode } from '../web/access.mjs';
import { createWebViewer } from '../web/console.mjs';
import { serve } from '../web/server.mjs';

export const webCommands = {
  setWebMode: z.object({ enabled: z.boolean() }).strict(),
  openLocalWeb: z.object({}).strict(),
  webSettings: z.object({
    action: z.enum(['settings', 'code', 'security/sessions', 'security/domain', 'security/setup',
      'security/password', 'security/confirm', 'security/remove-password', 'security/remove-key',
      'agents/revoke', 'agents/issue', 'agents/media']),
    body: z.record(z.string(), z.unknown()).optional(),
  }).strict(),
};

export async function desktopWeb({ context, directory, webRoot, version, getAdbError, forget, openBrowser,
  ports = desktopPorts }) {
  const webDirectory = join(directory, 'web');
  const codes = join(webDirectory, 'login');
  const viewer = await createWebViewer({ context, directory, webDirectory, version,
    httpsPort: ports.port, getAdbError, forget });
  let server;
  try {
    server = await serve({ manager: viewer, webRoot, codes, tls: 'auto', desktop: true, ...ports });
  } catch (error) {
    viewer.stop();
    throw error;
  }
  return {
    viewer,
    enabled: () => server.config().enabled,
    async invoke(name, args) {
      switch (name) {
        case 'setWebMode': return server.setEnabled(args.enabled);
        case 'webSettings': return server.manage(args.action, args.body);
        case 'openLocalWeb': {
          const port = server.localPort;
          if (!port || !server.config().enabled) throw new Error('Web access is disabled');
          const ticket = await issueCode(codes, true);
          if (port !== server.localPort) throw new Error('Web access changed');
          return openBrowser('http://127.0.0.1:' + port + '/#' + ticket);
        }
        default: throw new Error('Unknown Web action');
      }
    },
    async stop() { try { await server.close(); } finally { viewer.stop(); } },
  };
}
