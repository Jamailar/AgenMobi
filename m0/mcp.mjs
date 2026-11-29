#!/usr/bin/env node
import { serveAgenMobi } from '../src/mcp/bridge.mjs';

serveAgenMobi(['list_devices', 'get_screen', 'tap', 'type_text']);
