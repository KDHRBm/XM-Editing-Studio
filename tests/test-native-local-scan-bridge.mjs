import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { build } from 'esbuild';

test('native WebView bridge forwards local scan/reuse with no model, while AI scans still require credentials', async () => {
  const bundle = await build({ entryPoints: ['app/native-host/native-bridge.mjs'], bundle: true, write: false, platform: 'browser', format: 'iife' });
  let receive;
  const commands = [];
  const context = {
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    location: { origin: 'http://xm.local', href: 'http://xm.local/index.html', pathname: '/index.html', search: '' },
    chrome: { webview: {
      addEventListener: (_event, listener) => { receive = listener; },
      postMessage: raw => { const command = JSON.parse(raw); commands.push(command); queueMicrotask(() => receive({ data: { id: command.id, result: { ready: true } } })); },
    } },
    setTimeout, clearTimeout, setInterval, clearInterval, URL, URLSearchParams, AbortController, AbortSignal, TextEncoder,
    crypto: globalThis.crypto, Response, Request, Headers, console,
    fetch: async () => { throw Error('No network expected'); },
    addEventListener() {}, dispatchEvent() {}, localStorage: { getItem: () => null },
  };
  context.window = context;
  vm.runInNewContext(bundle.outputFiles[0].text, context, { filename: 'native-bridge-test.js' });
  await context.blackObsidian.jianyingAction('scan', { localScan: true });
  await context.blackObsidian.jianyingAction('scan', { localScan: true, reuseLocalScan: true });
  assert.equal(commands.length, 2);
  assert.deepEqual(commands.map(c => c.payload), [
    { action: 'scan', args: { localScan: true } },
    { action: 'scan', args: { localScan: true, reuseLocalScan: true } },
  ]);
  await assert.rejects(context.blackObsidian.jianyingAction('scan', {}));
  assert.equal(commands.length, 2, 'missing AI credentials must not launch a scan');
});
