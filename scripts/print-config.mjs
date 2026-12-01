import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

try {
  const { values } = parseArgs({ options: {
    demo: { type: 'boolean' }, 'data-dir': { type: 'string' }, write: { type: 'boolean' },
  } });
  if (values.demo && values['data-dir'] !== undefined) throw new Error('Choose --demo or --data-dir.');
  const args = [fileURLToPath(new URL('../src/server.mjs', import.meta.url))];
  if (values.demo) args.push('--data-dir', fileURLToPath(new URL('../demo-data', import.meta.url)));
  if (values['data-dir'] !== undefined) args.push('--data-dir', path.resolve(values['data-dir']));
  if (values.write) args.push('--write');
  console.log(JSON.stringify({ mcpServers: { projispace: { command: process.execPath, args } } }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
