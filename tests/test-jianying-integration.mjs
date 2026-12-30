import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { buildJianyingAIRequest, requestJianyingAI } from '../app/electron/jianying-ai.mjs';
import { createQuickLaunch } from '../app/electron/quick-launch.mjs';
import { splitScript } from '../app/shared/script-score.mjs';

const connection = { provider: { protocol: 'gemini', baseUrl: 'https://example.com/v1beta', apiKey: 'secret-fixture' }, model: 'gemini-test' };
test('existing Gemini/relay connections carry images correctly and keys never go in request bodies', async () => {
  const native = buildJianyingAIRequest(connection, { prompt: 'test', image: 'YWJj' });
  assert.match(native.url.pathname, /v1beta\/models\/gemini-test:generateContent$/);
  assert.equal(native.body.contents[0].parts[1].inlineData.data, 'YWJj'); assert.doesNotMatch(JSON.stringify(native.body), /secret-fixture/);
  const relay = { ...connection, provider: { ...connection.provider, protocol: 'openai', baseUrl: 'https://example.com/v1/chat/completions' } };
  const request = buildJianyingAIRequest(relay, { prompt: 'test', image: 'YWJj' });
  assert.equal(request.url.pathname, '/v1/chat/completions'); assert.match(request.body.messages[0].content[1].image_url.url, /^data:image\/jpeg;base64,/);
  let calls = 0;
  const output = await requestJianyingAI(connection, { prompt: 'test' }, null, async () => { calls++; return { ok: true, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: '[]' }] } }] }) }; });
  assert.equal(output, '[]'); assert.equal(calls, 1);
  await assert.rejects(requestJianyingAI(connection, { prompt: 'test' }, null, async () => ({ ok: false, status: 401, text: async () => JSON.stringify({ error: { message: 'Bad secret-fixture' } }) })), error => !error.message.includes('secret-fixture') && error.message.includes('401'));
});
test('quick folders persist eight entries, only configured folders open, removal never deletes contents', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xm-quick-test-'));
  try {
    let count = 0; const opened = [];
    const options = { settingsFile: path.join(root, 'quick.json'), shell: { openPath: async value => { opened.push(value); return ''; } }, chooseDirectory: async () => { const folder = path.join(root, String(++count)); await fs.mkdir(folder); return folder; }, discover: async () => [] };
    const quick = createQuickLaunch(options); let state;
    const additions = await Promise.allSettled(Array.from({ length: 10 }, () => quick.addFolder()));
    assert.equal(additions.filter(item => item.status === 'fulfilled').length, 8);
    assert.equal(count, 8, 'extra concurrent clicks do not open extra dialogs or lose saved folders');
    state = await quick.scan();
    assert.equal(state.folders.length, 8); await assert.rejects(quick.addFolder(), /八个/);
    await quick.openFolder(state.folders[0].id); assert.deepEqual(opened, [state.folders[0].path]);
    await assert.rejects(quick.openFolder('unconfigured'), /不存在/);
    const persisted = await createQuickLaunch(options).scan(); assert.equal(persisted.folders.length, 8);
    await quick.removeFolder(state.folders[0].id); assert.equal((await fs.stat(state.folders[0].path)).isDirectory(), true);
    await assert.rejects(quick.launch(), /未找到/); assert.equal(opened.length, 1);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test('shortcut launch uses only a discovered existing executable and never launches during detection', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xm-launch-test-'));
  try {
    const file = path.join(root, 'JianyingPro.exe'); await fs.writeFile(file, 'fixture-not-executable');
    const opened = []; const quick = createQuickLaunch({ settingsFile: path.join(root, 'settings.json'), discover: async () => [{ path: file }], shell: { openPath: async value => { opened.push(value); return ''; } } });
    await quick.scan(); assert.equal(opened.length, 0); await assert.rejects(quick.select('C:/arbitrary.exe'), /重新检测/);
    await quick.select(file); await quick.launch(); assert.deepEqual(opened, [file]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test('subtitle punctuation survives line breaks, including a trailing comma', () => {
  const lines = splitScript('[EN] A: Hello,\n[EN] B: Go.\n[EN] A: Wait... No,.');
  assert.equal(lines[0].text, 'Hello,'); assert.ok(lines.some(line => line.text === 'Go.'));
  assert.equal(lines.map(line => line.text).join(' ').replace(/\s/g, ''), 'Hello,Go.Wait...No,.');
});

const saved = new Map();
globalThis.localStorage = { getItem: key => saved.get(key) || null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
globalThis.i = { useDeferredValue: value => value, createElement: (type, props, ...children) => typeof type === 'function' ? type({ ...(props || {}), children }) : ({ type, props: props || {}, children }), useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}], useEffect: () => {}, useMemo: fn => fn(), useRef: value => ({ current: value }), useSyncExternalStore: (_subscribe, snapshot) => snapshot() };
const compiled = await build({ entryPoints: ['app/src/upgrade.jsx'], bundle: true, write: false, platform: 'browser', format: 'esm', jsxFactory: 'i.createElement', jsxFragment: 'i.Fragment' });
const ui = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
function nodes(tree, predicate) { if (!tree || typeof tree !== 'object') return []; return [...(predicate(tree) ? [tree] : []), ...(tree.children || []).flat(Infinity).flatMap(child => nodes(child, predicate))]; }
const textOf = tree => (tree?.children || []).flat(Infinity).map(child => typeof child === 'object' ? textOf(child) : child ?? '').join('');

test('mode selection is not overwritten by an older status poll', async () => {
  const previousHooks = globalThis.i, previousApi = globalThis.blackObsidian;
  const slots = [], effects = []; let slot = 0, resolvePoll;
  const status = { queue: [], plan: [], logs: [], templates: [], waits: {}, ready: true, busy: false, mode: 'wait_close' };
  globalThis.i = {
    ...previousHooks,
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: initial => { const index = slot++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
    useRef: initial => { const index = slot++; return slots[index] ||= { current: initial }; },
    useEffect: fn => effects.push(fn),
  };
  globalThis.blackObsidian = { jianyingAction: action => action === 'status' ? new Promise(resolve => { resolvePoll = resolve; }) : Promise.resolve(status) };
  const render = () => { slot = 0; return ui.JianyingStudio({ active: true, providers: [], onNavigate: () => {} }); };
  let cleanup;
  try {
    let tree = render();
    cleanup = effects.find(fn => fn.toString().includes('"status"'))();
    await nodes(tree, node => node.props?.['aria-label'] === '导出模式')[0].props.onChange({ target: { value: 'wait_close' } });
    resolvePoll({ ...status, mode: 'return_home' });
    await new Promise(resolve => setImmediate(resolve));
    tree = render();
    assert.equal(nodes(tree, node => node.props?.['aria-label'] === '导出模式')[0].props.value, 'wait_close');
  } finally { cleanup?.(); globalThis.i = previousHooks; globalThis.blackObsidian = previousApi; }
});

test('failed row resumes its own checkpoint and retry count changes are saved', async () => {
  const previousHooks = globalThis.i, previousApi = globalThis.blackObsidian;
  const calls = [];
  const state = { queue: [{name:'已完成',st:'完成'}, {name:'第21集',st:'失败'}], plan:[], logs:[], templates:[], waits:{}, ready:true, busy:false, retryCount:2, retryIndex:1 };
  globalThis.i = { ...previousHooks, useState: initial => {
    const value = typeof initial === 'function' ? initial() : initial;
    return [value?.status === '正在准备本地引擎…' ? state : value, () => {}];
  }};
  globalThis.blackObsidian = { jianyingAction: async (action,args) => {calls.push({action,args}); return state;} };
  try {
    const tree = ui.JianyingStudio({ active:true, providers:[], onNavigate:()=>{} });
    const retry = nodes(tree, node => node.type === 'button' && textOf(node) === '尝试重试');
    assert.equal(retry.length,1);
    retry[0].props.onClick();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(calls[0],{action:'export',args:{index:1,retry:true}});
    const control = nodes(tree,node=>node.props?.['aria-label']==='失败自动重试次数')[0];
    assert.equal(control.props.value,2);
    await control.props.onChange({target:{value:'0'}});
    assert.deepEqual(calls[1],{action:'settings',args:{retryCount:0}});
  } finally {globalThis.i=previousHooks;globalThis.blackObsidian=previousApi;}
});
test('sixth page exposes five separately collapsible panels and reuses existing provider choices', () => {
  const tree = ui.JianyingStudio({ active: true, providers: [{ id: 'existing', name: '已有连接', protocol: 'openai', models: ['gemini-test'], apiKey: 'hidden-key' }], onNavigate: () => {} });
  const toggles = nodes(tree, node => node.type === 'button' && node.props['aria-controls']?.startsWith('jy-'));
  assert.equal(toggles.length, 5); assert.equal(new Set(toggles.map(item => item.props['aria-controls'])).size, 5);
  assert.match(textOf(tree), /已有连接/); assert.doesNotMatch(textOf(tree), /hidden-key/);
  const exportPanel = nodes(tree, node => node.props.id === 'jy-export')[0];
  const connections = nodes(tree, node => node.props.id === 'jy-settings')[0];
  assert.match(textOf(exportPanel), /导出模式与参数/); assert.match(textOf(exportPanel), /调整等待时间参数/);
  assert.match(textOf(exportPanel), /导出 → 确认导出 → 关闭导出界面 → 关闭草稿/);
  assert.doesNotMatch(textOf(exportPanel), /F9/);
  assert.doesNotMatch(textOf(connections), /坐标模板|保存等待时间/);
  const optionsToggle = nodes(exportPanel, node => node.props['aria-controls'] === 'bos-jy-export-options-body')[0];
  assert.equal(optionsToggle.props['aria-expanded'], true);
});

test('startup and partial engine replies keep the tool page usable', () => {
  const hooks = globalThis.i;
  try {
    for (const reply of [null, {}, { queue:null, plan:null, templates:null, logs:null, waits:null, resolution:{} }]) {
      globalThis.i = { ...hooks, useState: initial => {
        const value = typeof initial === 'function' ? initial() : initial;
        return [value?.status === '正在准备本地引擎…' ? reply : value, () => {}];
      } };
      const tree = ui.JianyingStudio({active:true, providers:[null,{id:'loading',models:null}],onNavigate:()=>{}});
      assert.match(textOf(tree), /批量导出/);
      assert.equal(nodes(tree,node=>node.props?.['aria-label']==='导出模式')[0].props.disabled,true);
      assert.equal(nodes(tree,node=>node.props?.role==='tab' && node.props.className?.includes('bos-stage-tab')).length,5);
    }
  } finally { globalThis.i=hooks; }
});
test('five top stage cards select their own Jianying section and persist the choice', () => {
  globalThis.document = { querySelector: () => null };
  const tree = ui.JianyingStudio({ active: true, providers: [], onNavigate: () => {} });
  const tabs = nodes(tree, node => node.type === 'button' && node.props.role === 'tab' && node.props.className?.includes('bos-stage-tab'));
  assert.equal(tabs.length, 5);
  for (const [index, stage] of ['export', 'subtitles', 'rename', 'watermark', 'video-repair'].entries()) {
    assert.match(textOf(tabs[index]), new RegExp(['批量导出', '字幕工程', '批量改名', '样片水印', '视频修复'][index]));
    tabs[index].props.onClick();
    assert.equal(saved.get('xm.jianying.stage'), stage);
  }
});

test('subtitle tools expose draft punctuation restoration with explicit backup and restart guidance', async () => {
  const calls = [];
  globalThis.blackObsidian = { jianyingAction: async (...args) => { calls.push(args); return {}; } };
  try {
    const tree = ui.JianyingStudio({ active: true, providers: [], onNavigate: () => {} });
    const panel = nodes(tree, node => node.props.id === 'jy-subtitles')[0];
    const button = nodes(panel, node => node.type === 'button' && textOf(node) === '检查并还原标准标点')[0];
    assert(button); assert.equal(button.props.disabled, true, 'No operation before a draft directory and ready engine');
    assert.match(textOf(panel), /还原标点和拆分会自动关闭剪映/); assert.match(textOf(panel), /自动备份/);
    assert.match(textOf(panel), /重新打开草稿/);
    await button.props.onClick(); assert.equal(calls[0][0], 'restore_punctuation');
  } finally { delete globalThis.blackObsidian; }
});
test('subtitle engineering exposes adjustable four-line split with draft preview and backup', async () => {
  const calls = [];
  globalThis.blackObsidian = { jianyingAction: async (...args) => { calls.push(args); return {}; } };
  try {
    const tree = ui.JianyingStudio({ active: true, providers: [], onNavigate: () => {} });
    const panel = nodes(tree, node => node.props.id === 'jy-subtitles')[0];
    const button = nodes(panel, node => node.type === 'button' && textOf(node) === '检查并拆分四行字幕')[0];
    assert(button); assert.equal(button.props.disabled, true);
    assert.match(textOf(panel), /中点附近的逗号后拆分/); assert.match(textOf(panel), /自动备份/);
    assert.equal(nodes(panel, node => node.props['aria-label'] === '英文每行字符')[0].props.value, 22);
    assert.equal(nodes(panel, node => node.props['aria-label'] === '中文每行字符')[0].props.value, 12);
    await button.props.onClick(); assert.deepEqual(calls.at(-1).slice(0, 2), ['split_long_subtitles', { englishChars: 22, chineseChars: 12 }]);
  } finally { delete globalThis.blackObsidian; }
});

test('pasting subtitle directories saves both paths immediately', async () => {
  const calls = [];
  globalThis.blackObsidian = { jianyingAction: async (...args) => { calls.push(args); return {}; } };
  try {
    const tree = ui.JianyingStudio({ active: true, providers: [], onNavigate: () => {} });
    const panel = nodes(tree, node => node.props.id === 'jy-subtitles')[0];
    for (const [label, key, path] of [
      ['剪映草稿根目录', 'draftDir', 'D:\\字幕\\龙骸契约'],
      ['字幕导出文件夹', 'subtitleOutput', 'D:\\字幕\\龙骸契约-SRT'],
    ]) {
      const input = nodes(panel, node => node.type === 'input' && node.props['aria-label'] === label)[0];
      assert.equal(nodes(panel, node => node.type === 'button' && textOf(node) === '保存路径').length, 0);
      let prevented = false;
      await input.props.onPaste({ clipboardData: { getData: () => path }, currentTarget: { selectionStart: 0, selectionEnd: 0 }, preventDefault: () => { prevented = true; } });
      assert.equal(prevented, true);
      assert.deepEqual(calls.at(-1), ['paths', { [key]: path }]);
    }
    assert.equal(calls.length, 2);
  } finally { delete globalThis.blackObsidian; }
});
test('workspace removes music requirements and SRT restoration while preserving direct-copy fallback', () => {
  globalThis.window = { location: { origin: 'http://127.0.0.1:37651' } };
  globalThis.i.useLayoutEffect = () => {};
  globalThis.i.useCallback = fn => fn;
  const tree = ui.ScriptAutomation({ providers: [], automation: { queue: {}, jobs: [], running: false }, onNavigate: () => {} });
  assert.doesNotMatch(textOf(tree), /配乐要求|选择 SRT|下载标点还原/);
  assert.match(textOf(tree), /原工具方式/); assert.match(textOf(tree), /复制到剪映/);
});
test('draft scanning offers DeepSeek without API while the rename model stays Gemini', () => {
  saved.set('xm.jianying.scan-model', 'webai:deepseek::DeepSeek');
  const tree = ui.JianyingStudio({ active: true, providers: [], onNavigate: () => {} });
  const select = nodes(tree, node => node.type === 'select' && node.props['aria-label'] === '草稿扫描模型')[0];
  assert.equal(select.props.value, 'webai:deepseek::DeepSeek');
  assert.match(textOf(select), /DeepSeek.*无需 API/);
  assert.match(textOf(tree), /复用.*登录账号/);
  const settings = nodes(tree, node => node.props.id === 'jy-settings')[0];
  assert.doesNotMatch(textOf(settings), /DeepSeek/);
  saved.delete('xm.jianying.scan-model');
});
test('DeepSeek scan passes the configured Gemini connection for invalid-coordinate recovery', async () => {
  saved.set('xm.jianying.scan-model', 'webai:deepseek::DeepSeek');
  const calls = [];
  globalThis.blackObsidian = { jianyingAction: async (...args) => { calls.push(args); return {}; } };
  try {
    const tree = ui.JianyingStudio({ active: true, providers: [{ id: 'gemini', name: 'Gemini', protocol: 'gemini', baseUrl: 'https://example.invalid/v1beta', apiKey: 'test', models: ['gemini-test'] }], onNavigate: () => {} });
    const scanButton = nodes(tree, node => node.type === 'button' && textOf(node) === 'AI 扫描草稿')[0];
    await scanButton.props.onClick();
    assert.equal(calls[0][0], 'scan');
    assert.equal(calls[0][2].provider.webId, 'deepseek');
    assert.equal(calls[0][2].fallbackGemini?.model, 'gemini-test');
  } finally { delete globalThis.blackObsidian; saved.delete('xm.jianying.scan-model'); }
});
test('right rail displays eight-folder capacity and an accessible resize handle', () => {
  const rail = ui.QuickRail(); assert.match(textOf(rail), /0 \/ 8/); assert.match(textOf(rail), /自动隐藏/);
  const handle = ui.SidebarResizer(); assert.equal(handle.props.role, 'separator'); assert.equal(handle.props['aria-orientation'], 'vertical');
  saved.set('xm.layout.v1', JSON.stringify({ autoHideRail: true }));
  const hidden = ui.QuickRail();
  const content = nodes(hidden, node => node.props.id === 'bos-quickrail-content')[0];
  assert.equal(content.props.inert, true); assert.equal(content.props['aria-hidden'], true);
  assert.equal(nodes(hidden, node => node.type === 'button' && node.props['aria-label'] === '展开快捷栏').length, 1);
  saved.delete('xm.layout.v1');
});
