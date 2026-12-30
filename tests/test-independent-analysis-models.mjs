import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { independentAnalysisModels, newProject, clearCurrentProject } from '../app/shared/script-projects.mjs';
import { WEB_ANALYZERS } from '../app/shared/script-analyzers.mjs';

const [deepseek, doubao] = WEB_ANALYZERS;
const geminiKey = 'g::gemini-test';
const script = '[EN] A: Welcome home.';
test('legacy models migrate once; new, cleared and explicitly blank drafts retain independent choices', () => {
  const legacy = independentAnalysisModels({ geminiKey: deepseek.key });
  assert.equal(legacy.libraryGeminiKey, deepseek.key);
  assert.equal(independentAnalysisModels({ ...legacy, geminiKey }).libraryGeminiKey, deepseek.key);
  assert.equal(independentAnalysisModels({ geminiKey, libraryGeminiKey: '' }).libraryGeminiKey, '');
  const project = newProject({ script, geminiKey, libraryGeminiKey: doubao.key });
  const cleared = clearCurrentProject({ projects: [project], activeId: project.id, history: [] }).projects[0];
  assert.equal(cleared.draft.geminiKey, geminiKey);
  assert.equal(cleared.draft.libraryGeminiKey, doubao.key);
});

const saved = new Map([['xiaoma.script-projects.v1', JSON.stringify({
  activeId: 'legacy', projects: [{ id: 'legacy', draft: { script, geminiKey: deepseek.key }, recommendation: null }],
  history: [{ id: 'old-history', draft: { script: '[EN] B: Yesterday.', geminiKey: doubao.key }, recommendation: null }],
})]]);
globalThis.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
globalThis.i = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useRef: value => ({ current: value }), useEffect: () => {}, useLayoutEffect: () => {}, useMemo: fn => fn(),
  useCallback: fn => fn,
  useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
};
const bundle = await build({ stdin: { contents: "export {ScriptAutomation} from '../app/src/ScriptAutomation.jsx'; export {useScriptProjects} from '../app/src/ScriptProjects.jsx';", resolveDir: fileURLToPath(new URL('.', import.meta.url)) }, bundle: true, write: false, format: 'esm', jsxFactory: 'i.createElement', jsxFragment: 'i.Fragment' });
const load = suffix => import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text + '\n//' + suffix).toString('base64'));
const ui = await load('first');
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...(tree.children || []).flat(Infinity).flatMap(nodes)];
const textOf = tree => typeof tree === 'string' ? tree : (tree?.children || []).flat(Infinity).map(textOf).join('');
const find = (tree, label) => nodes(tree).find(node => node.props['aria-label'] === label);
const providers = [{ id: 'g', protocol: 'gemini', name: 'Gemini', models: ['gemini-test'], apiKey: 'fixture' }, { id: 's', protocol: 'suno', name: 'Suno', models: ['suno-test'], apiKey: 'fixture' }];
const captured = {};
const queue = { add: (...args) => { captured.queue = args; return 'job'; }, addSegment: (...args) => { captured.segment = args; return 'segment-job'; }, startOnly: () => {}, start: () => {} };
const render = () => ui.ScriptAutomation({ providers, automation: { queue, running: false, jobs: [] }, onNavigate: () => {} });
const library = tree => nodes(tree).find(n => n.props.catalogOnly);

test('the generation selector preserves the saved library model through reloads and script switching', async () => {
  let tree = render();
  assert.equal(find(tree, '剧本分析模型').props.value, deepseek.key);
  assert.equal(library(tree).props.input.libraryGeminiKey, deepseek.key);
  ui.useScriptProjects().change({ libraryGeminiKey: doubao.key });
  find(tree, '剧本分析模型').props.onChange({ target: { value: geminiKey } });
  tree = render();
  assert.equal(find(tree, '剧本分析模型').props.value, geminiKey);
  assert.equal(library(tree).props.input.libraryGeminiKey, doubao.key);
  const persisted = JSON.parse(saved.get('xiaoma.script-projects.v1'));
  assert.equal(persisted.projects[0].draft.libraryGeminiKey, doubao.key);
  assert.equal(persisted.history[0].draft.libraryGeminiKey, doubao.key);
  const reloaded = await load('reload');
  assert.equal(reloaded.useScriptProjects().project.draft.geminiKey, geminiKey);
  assert.equal(reloaded.useScriptProjects().project.draft.libraryGeminiKey, doubao.key);
  ui.useScriptProjects().add();
  ui.useScriptProjects().change({ geminiKey: deepseek.key, libraryGeminiKey: geminiKey });
  ui.useScriptProjects().select('legacy');
  assert.equal(find(render(), '剧本分析模型').props.value, geminiKey);
  assert.equal(library(render()).props.input.libraryGeminiKey, doubao.key);
});

test('queuing Suno uses the generation model and preserves the independent saved library model', async () => {
  const oldApi = globalThis.blackObsidian;
  const requests = [];
  globalThis.blackObsidian = { getMusicLibrary: async () => ({ directories: [], tracks: [], revision: 'ready' }), analyzeWebScript: async request => { requests.push(request); return { analysis: { summary: '温暖重逢', keywords: ['温暖'] }, matches: [], total: 0, evaluated: 0 }; } };
  try {
    const tree = render();
    await nodes(tree).find(n => n.type === 'button' && textOf(n) === '加入队列').props.onClick();
    assert.equal(captured.queue[1].key, geminiKey);
    assert.equal(captured.queue[0].libraryGeminiKey, doubao.key);
    assert.equal(requests.length, 0, 'queuing must not call either website or Suno');
  } finally { globalThis.blackObsidian = oldApi; }
});

test('Suno style persists per script, stays with queued jobs and resets on new or cleared scripts', async () => {
  const style = '国产玄幻修仙短剧，国风动漫，古筝与竹笛';
  const field = () => find(render(), '整体音乐风格');
  assert.equal(field().props.value, '');
  field().props.onChange({ target: { value: style } });
  assert.equal(field().props.value, style);
  assert.equal(library(render()).props.input.hint, '');
  const reloaded = await load('style-reload');
  assert.equal(reloaded.useScriptProjects().project.draft.sunoStyle, style);
  const original = ui.useScriptProjects().project.id;
  await nodes(render()).find(n => n.type === 'button' && textOf(n) === '加入队列').props.onClick();
  const queued = captured.queue[0];
  assert.equal(queued.hint, style);
  assert.equal(queued.script, script);
  ui.useScriptProjects().add();
  assert.equal(field().props.value, '');
  ui.useScriptProjects().change({ script, sunoStyle: '现代都市' });
  ui.useScriptProjects().close(original);
  const item = ui.useScriptProjects().history.find(item => item.draft.sunoStyle === style);
  ui.useScriptProjects().restore(item.id);
  assert.equal(field().props.value, style);
  ui.useScriptProjects().clearCurrent();
  assert.equal(field().props.value, '');
  assert.equal(queued.hint, style);
});
