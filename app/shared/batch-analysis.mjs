import { DSH_EPISODE_WINDOW } from './music-recommendation-policy.mjs';
import { SCRIPT_LIMIT, splitScript, segmentOptions } from './script-score.mjs';
import { extractChineseSubtitles } from './chinese-subtitles.mjs';

export const BATCH_TEXT_LIMIT = 1000000;
export const BATCH_TASK_LIMIT = 200;
export const BATCH_PROJECT_LIMIT = 5;
export const BATCH_GROUP_CHARACTERS = 60000;
export const BATCH_GROUP_EPISODES = 12;
const fail = message => { throw new Error(message); };
const digits = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
export function episodeNumber(text) {
  if (/^\d+$/.test(text)) return Number(text);
  if (!/[十百千]/.test(text)) return Number([...text].map(char => digits[char] ?? '').join(''));
  let total = 0, digit = 0;
  for (const char of text) {
    if (char in digits) digit = digits[char];
    else { total += (digit || 1) * ({ 十: 10, 百: 100, 千: 1000 }[char] || 0); digit = 0; }
  }
  return total + digit;
}
export function episodeHeading(line) {
  const title = line.normalize('NFKC').trim().replace(/^#{1,6}\s*/, '').replace(/^\*\*(.*?)\*\*$/, '$1');
  if (!title || title.length > 120 || /^(?:△|▲|\[(?:EN|ES|ZH|CN)\])/i.test(title)) return null;
  const match = title.match(/^(?:[【\[])?(?:第\s*)?([0-9零〇一二两三四五六七八九十百千]+)\s*[集话回](?=$|[\s:：\-—·、.。】\]])/)
    || title.match(/^(?:[【\[])?(?:EP(?:ISODE)?\.?\s*)(\d+)(?=$|[\s:：\-—·、.。】\]])/i)
    || title.match(/^[^:："“”\[\]【】]{1,50}?\s+第\s*([0-9零〇一二两三四五六七八九十百千]+)\s*集(?=$|[\s:：\-—·、.。])/);
  if (!match) return null;
  const number = episodeNumber(match[1]);
  return Number.isInteger(number) && number > 0 && number <= 9999 ? { number, title: line.trim().replace(/^#{1,6}\s*/, '').slice(0, 100) } : null;
}
export function splitEpisodes(text) {
  if (typeof text !== 'string' || !text.trim()) fail('请先粘贴多集剧本。');
  if (text.length > BATCH_TEXT_LIMIT) fail('一次最多粘贴 100 万字符，请分批导入。');
  const rows = text.replace(/\r\n?/g, '\n').split('\n');
  const headings = rows.flatMap((line, index) => { const heading = episodeHeading(line); return heading ? [{ ...heading, index }] : []; });
  if (!headings.length) fail('未找到集数标题。请让每集以单独一行的“第1集”“第一集”或“Episode 1”开头。');
  if (headings.length > BATCH_TASK_LIMIT) fail('每批最多 200 集，请拆分后导入。');
  const preamble = rows.slice(0, headings[0].index).join('\n').trim();
  const seen = new Set();
  const episodes = headings.map((heading, index) => {
    if (seen.has(heading.number)) fail(`同一批出现重复的第 ${heading.number} 集，请检查标题，或将不同剧目分批导入。`);
    seen.add(heading.number);
    const end = headings[index + 1]?.index ?? rows.length;
    const body = rows.slice(heading.index + 1, end).join('\n').trim();
    if (!body) fail(`第 ${heading.number} 集只有标题，没有剧本正文。`);
    const script = [preamble, rows.slice(heading.index, end).join('\n').trim()].filter(Boolean).join('\n\n');
    if (script.length > SCRIPT_LIMIT) fail(`第 ${heading.number} 集超过 ${SCRIPT_LIMIT} 字符，请缩短该集或分批处理。`);
    return { episodeNumber: heading.number, title: heading.title, script, startLine: heading.index + 1, endLine: end };
  });
  return { episodes, preamble };
}
export function batchSubtitleLines(task, replacements) {
  const language = task.settings.subtitleLanguage;
  const rows = task.script.split('\n');
  const heading = rows.findIndex(line => episodeHeading(line));
  const subtitleScript = rows.map((line, index) => index <= heading ? '' : line).join('\n');
  if (language === 'zh') return extractChineseSubtitles(subtitleScript, replacements);
  // Retain the episode heading only as Latin-format context; the extractor
  // ignores heading text. Chinese extraction still excludes that entire row.
  const latin = splitScript(rows.map((line, index) => index < heading ? '' : line).join('\n'), language);
  // Prefer the same English/Spanish result as the workspace. Only a script
  // without those dialogue rows falls back to Chinese in batch auto mode.
  return language === 'auto' && !latin.length ? extractChineseSubtitles(subtitleScript, replacements) : latin;
}
export function nextBatchGroup(tasks, onlyIds = [], limits = {}) {
  const pending = tasks.filter(task => (!onlyIds.length || onlyIds.includes(task.id)) && ['queued', 'paused'].includes(task.status));
  const first = pending[0];
  if (!first) return [];
  const fast = ['fast','targeted'].includes(first.settings.analysisMode);
  const maximum = fast ? 20 : BATCH_GROUP_EPISODES;
  const episodeLimit = Math.min(fast ? Math.min(20, Math.floor(120 / (first.settings.segmented ? first.settings.segmentCount || 3 : 1))) : first.settings.segmented ? Math.min(BATCH_GROUP_EPISODES, Math.floor(24 / (first.settings.segmentCount || 3))) : BATCH_GROUP_EPISODES, limits.episodes || maximum);
  const characterLimit = Math.min(BATCH_GROUP_CHARACTERS, limits.characters || BATCH_GROUP_CHARACTERS);
  let length = 0; const group = [];
  for (const task of pending) {
    if (task.projectId !== first.projectId || task.settings.analyzerKey !== first.settings.analyzerKey || !!task.settings.segmented !== !!first.settings.segmented || (task.settings.segmented && task.settings.segmentCount !== first.settings.segmentCount)) continue;
    if (!!task.settings.manualWeb !== !!first.settings.manualWeb) continue;
    if ((task.settings.analysisMode || 'standard') !== (first.settings.analysisMode || 'standard') || (task.operation || 'analyze') !== (first.operation || 'analyze')) continue;
    if (group.length && (group.length >= episodeLimit || length + task.script.length > characterLimit)) break;
    group.push(task); length += task.script.length;
  }
  return group;
}

// The queue is independent of the current page; one website conversation runs at a time.
// Providers and credentials are resolved at execution and never persisted with the scripts.
export function createBatchAnalysisQueue({ load, save, analyze, extract = task => batchSubtitleLines(task), makeId = () => crypto.randomUUID(), groupLimits = () => ({}) }) {
  let state = { loaded: false, running: false, activeIds: [], progress: null, projects: [], activeProjectId: '', tasks: [], error: '' };
  let pendingSave = Promise.resolve(), run = null, controller = null, generation = 0, initializing;
  const listeners = new Set();
  const publish = patch => { state = { ...state, ...patch }; listeners.forEach(fn => fn()); };
  const persist = () => {
    const data = { version: 2, projects: state.projects, activeProjectId: state.activeProjectId, tasks: state.tasks };
    pendingSave = pendingSave.catch(() => {}).then(() => save(data));
    return pendingSave.catch(error => { publish({ error: `任务保存失败：${error.message}。请先导出备份，再继续分析。` }); throw error; });
  };
  const update = (id, patch) => publish({ tasks: state.tasks.map(task => task.id === id ? { ...task, ...patch } : task) });
  const initialize = () => initializing ||= (async () => {
    try {
      const data = await load();
      if (data && (![1, 2].includes(data.version) || !Array.isArray(data.tasks))) fail('任务存档格式无效，请先备份。');
      let projects = data?.version === 2 ? data.projects : [];
      let tasks = (data?.tasks || []).map(task => ({ ...task, status: task.status === 'analyzing' ? 'paused' : task.status }));
      if (data?.version === 1 && tasks.length) {
        const id = makeId(); projects = [{ id, name: '未命名剧本', createdAt: new Date().toISOString() }];
        tasks = tasks.map(task => ({ ...task, projectId: id }));
      }
      if (!Array.isArray(projects) || projects.length > BATCH_PROJECT_LIMIT || projects.some(p => typeof p.id !== 'string' || !p.id || typeof p.name !== 'string' || !p.name.trim()) || new Set(projects.map(p => p.id)).size !== projects.length || tasks.some(task => !projects.some(p => p.id === task.projectId))) fail('剧目分组存档无效，请先导出备份。');
      publish({ loaded: true, tasks, projects, activeProjectId: projects.some(p => p.id === data?.activeProjectId) ? data.activeProjectId : projects[0]?.id || '' });
    } catch (error) { publish({ error: `无法读取跑量任务：${error.message}` }); }
  })();
  const assertIdle = () => { if (!state.loaded) fail('任务存档尚未加载。'); if (run || state.running) fail('请先中断当前分析，再修改任务。'); };
  let mutating = false;
  const api = {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    snapshot: () => state,
    backup(projectId) { return { version: 2, projects: state.projects.filter(p => !projectId || p.id === projectId), activeProjectId: projectId || state.activeProjectId, tasks: state.tasks.filter(t => !projectId || t.projectId === projectId) }; },
    initialize,
    async selectProject(id) {
      if (!state.projects.some(p => p.id === id)) fail('剧目不存在。');
      const previous = state.activeProjectId; publish({ activeProjectId: id });
      try { await persist(); } catch (error) { publish({ activeProjectId: previous }); throw error; }
    },
    async createProject(name) {
      assertIdle(); name = String(name || '').trim();
      if (!name || name.length > 40) fail('请输入 1–40 个字符的剧名。');
      const existing = state.projects.find(p => p.name === name);
      if (existing) { await this.selectProject(existing.id); return existing.id; }
      if (state.projects.length >= BATCH_PROJECT_LIMIT) fail('最多保留 5 个剧本，请先删除不再需要的剧目。');
      const project = { id: makeId(), name, createdAt: new Date().toISOString() };
      const previous = { projects: state.projects, activeProjectId: state.activeProjectId };
      publish({ projects: [...state.projects, project], activeProjectId: project.id });
      try { await persist(); } catch (error) { publish(previous); throw error; }
      return project.id;
    },
    async renameProject(id, name) {
      assertIdle(); name = String(name || '').trim();
      if (!name || name.length > 40 || !state.projects.some(p => p.id === id)) fail('请输入有效的剧名。');
      if (state.projects.some(p => p.id !== id && p.name === name)) fail('已存在同名剧目，请切换对应选项卡。');
      const previous = state.projects; publish({ projects: state.projects.map(p => p.id === id ? { ...p, name } : p) });
      try { await persist(); } catch (error) { publish({ projects: previous }); throw error; }
    },
    async removeProject(id) {
      assertIdle();
      const previous = { projects: state.projects, activeProjectId: state.activeProjectId, tasks: state.tasks };
      const projects = state.projects.filter(p => p.id !== id);
      publish({ projects, tasks: state.tasks.filter(t => t.projectId !== id), activeProjectId: state.activeProjectId === id ? projects[0]?.id || '' : state.activeProjectId });
      try { await persist(); } catch (error) { publish(previous); throw error; }
    },
    async import(episodes, settings, projectId = state.activeProjectId) {
      assertIdle();
      if (!episodes.length) fail('没有可导入的集数。');
      if (!settings.analyzerKey) fail('请选择分析模型。');
      if (!['auto', 'en', 'es', 'zh'].includes(settings.subtitleLanguage)) fail('请选择有效字幕语言。');
      // Existing API callers retain their unnamed workspace; the UI asks for a title.
      if (!projectId && !state.projects.length) projectId = await this.createProject('未命名剧本');
      if (!state.projects.some(p => p.id === projectId)) fail('请先选择或创建剧目。');
      const batchId = makeId(), now = new Date().toISOString();
      const safeSettings = { analyzerKey: settings.analyzerKey, subtitleLanguage: settings.subtitleLanguage, manualWeb: !!settings.manualWeb, analysisMode:['fast','targeted'].includes(settings.analysisMode) ? settings.analysisMode : 'standard', ...segmentOptions(settings) };
      const added = episodes.filter(episode => !state.tasks.some(task => task.projectId === projectId && task.script === episode.script && (task.settings.analysisMode || 'standard') === safeSettings.analysisMode && task.settings.analyzerKey === safeSettings.analyzerKey && task.settings.subtitleLanguage === safeSettings.subtitleLanguage && !!task.settings.manualWeb === safeSettings.manualWeb && !!task.settings.segmented === safeSettings.segmented && (!safeSettings.segmented || task.settings.segmentCount === safeSettings.segmentCount))).map(episode => ({ ...episode, id: makeId(), batchId, projectId, settings: safeSettings, status: 'queued', createdAt: now, subtitleCount: null, result: null, error: '' }));
      if (state.tasks.length + added.length > BATCH_TASK_LIMIT) fail('最多保留 200 个任务。请先导出结果并清理不再需要的任务。');
      const previous = state.tasks;
      publish({ tasks: [...state.tasks, ...added], error: '' });
      try { await persist(); } catch (error) { publish({ tasks: previous }); throw error; }
      return added.length;
    },
    async remove(id) { assertIdle(); const previous = state.tasks; publish({ tasks: state.tasks.filter(task => task.id !== id), error: '' }); try { await persist(); } catch (error) { publish({ tasks: previous }); throw error; } },
    async clear(projectId) { assertIdle(); const previous = state.tasks; publish({ tasks: projectId ? state.tasks.filter(t => t.projectId !== projectId) : [], error: '' }); try { await persist(); } catch (error) { publish({ tasks: previous }); throw error; } },
    async retry(id, analyzerKey, options) { assertIdle(); const task = state.tasks.find(task => task.id === id); if (!task) return; const previous = state.tasks; update(id, { status: 'queued', operation:'analyze', error: '', settings: { ...task.settings, ...(analyzerKey ? { analyzerKey } : {}), ...(options ? {...segmentOptions(options),...(options.analysisMode ? {analysisMode:['fast','targeted'].includes(options.analysisMode)?options.analysisMode:'standard'} : {})} : {}) } }); try { await persist(); } catch(error) { publish({tasks:previous}); throw error; } },
    async supplement(id) { assertIdle(); const task=state.tasks.find(t=>t.id===id); if(!task?.result?.analysis) fail('请先完成剧情分析。'); const previous=state.tasks; update(id,{status:'queued',operation:'supplement',error:''}); try{await persist();}catch(error){publish({tasks:previous});throw error;} },
    pause() { generation++; controller?.abort(); publish({ running: false, progress: state.progress ? { ...state.progress, status: 'paused' } : null }); },
    dismissProgress() { if (!state.running) publish({ progress: null }); },
    start(onlyIds = []) {
      if (run) return run;
      if (mutating) return Promise.reject(new Error('正在保存剧目，请稍后再开始分析。'));
      if (!state.loaded) return Promise.reject(new Error('任务存档尚未加载。'));
      const token = ++generation;
      const pending = state.tasks.filter(task => (!onlyIds.length || onlyIds.includes(task.id)) && ['queued', 'paused'].includes(task.status));
      const progressFor = analyzerKey => ({ ids: pending.filter(task => task.settings.analyzerKey === analyzerKey).map(task => task.id), analyzerKey, startedAt: Date.now(), status: 'running' });
      publish({ running: true, error: '', progress: pending.length ? progressFor(pending[0].settings.analyzerKey) : null });
      run = (async () => {
        try {
          await persist();
          while (state.running && token === generation) {
            const next = state.tasks.find(task => (!onlyIds.length || onlyIds.includes(task.id)) && ['queued', 'paused'].includes(task.status));
            const group = nextBatchGroup(state.tasks, onlyIds, next ? groupLimits(next) : {});
            if (!group.length) break;
            controller = new AbortController();
            const analyzerKey = group[0].settings.analyzerKey;
            const numbers = group.map(task => task.episodeNumber);
            const batch = { batchFirst: Math.min(...numbers), batchLast: Math.max(...numbers), batchSize: group.length, phase: 'subtitles' };
            publish({ activeIds: group.map(task => task.id), progress: { ...(state.progress?.analyzerKey === analyzerKey ? state.progress : progressFor(analyzerKey)), ...batch } });
            const batchSignal = controller.signal;
            const reportStage = phase => {
              if (token === generation && !batchSignal.aborted && state.progress?.analyzerKey === analyzerKey && state.progress.phase !== phase) publish({ progress: { ...state.progress, phase } });
            };
            for (const task of group) update(task.id, { status: 'analyzing', error: '' });
            try {
              for (const task of group) update(task.id, { subtitleCount: extract(task).length });
              await persist();
              if (token !== generation) { for (const task of group) update(task.id, { status: 'paused' }); break; }
              const groupIds = new Set(group.map(task => task.id));
              const dsh = analyzerKey.startsWith('webai:dsh::');
              const windowSize = dsh ? DSH_EPISODE_WINDOW : 3;
              const includeNames = dsh || group[0].settings.analysisMode === 'targeted';
              const neighbors = state.tasks.filter(task => task.projectId === group[0].projectId && !groupIds.has(task.id)
                && (dsh || task.status === 'complete') && task.result
                && group.some(item => Math.abs(item.episodeNumber - task.episodeNumber) < windowSize))
                .map(task => {
                  const music = task.result.segments?.flatMap(segment => segment.matches || []) || task.result.matches || [];
                  const trackIds = [...new Set(music.map(match => match.id))];
                  const trackNames = includeNames ? [...new Set(music.map(match => match.title).filter(title => typeof title === 'string' && title.trim()))] : undefined;
                  return { episodeNumber: task.episodeNumber, trackIds, ...(includeNames ? { trackNames } : {}) };
                });
              const results = await analyze(group, controller.signal, neighbors, reportStage);
              if (token !== generation || controller.signal.aborted) { for (const task of group) update(task.id, { status: 'paused' }); break; }
              if (!Array.isArray(results) || results.length !== group.length || new Set(results.map(item => item?.id)).size !== group.length || group.some(task => !results.some(result => result?.id === task.id && ((result.value?.analysis && Array.isArray(result.value.matches)) || (task.settings.analysisMode==='targeted' && typeof result.error==='string' && result.error.trim()))))) fail('模型未完整返回本批次全部集数的配乐结果，请重试本批次。');
              reportStage('saving');
              for (const result of results) {
                const old=state.tasks.find(t=>t.id===result.id);
                const shared={usageHistory:[...(old?.usageHistory || []),...(result.usage ? [result.usage] : [])].slice(-30)};
                update(result.id,result.error?{...shared,status:'error',error:result.error,rawAnalysis:typeof result.rawAnalysis==='string'?result.rawAnalysis.slice(0,200000):undefined}:{...shared,status:'complete',error:'',rawAnalysis:undefined,operation:'analyze',result:result.value,revision:result.revision,analyzer:result.analyzer,completedAt:new Date().toISOString()});
              }
              await persist();
              const halt = results.find(result => result.haltReason);
              if (halt) {
                publish({ error: halt.haltReason });
                break;
              }
              if(results.some(result=>result.error))break;
            } catch (error) {
              for (const task of group) update(task.id, { status: token !== generation || controller.signal.aborted ? 'paused' : 'error', error: token !== generation ? '' : error.message, rawAnalysis:task===group[0]&&typeof error.rawAnalysis==='string'?error.rawAnalysis.slice(0,200000):undefined, ...(error.usage ? {usageHistory:[...(state.tasks.find(t=>t.id===task.id)?.usageHistory||[]),error.usage].slice(-30)} : {}) });
              await persist();
              break; // Authentication, service or persistence errors need attention before another request.
            }
          }
          await persist();
        } catch (error) { publish({ error: state.error || error.message }); }
        finally {
          controller = null; run = null;
          const progress = state.progress;
          const tasks = progress?.ids.map(id => state.tasks.find(task => task.id === id)).filter(Boolean) || [];
          const failed = tasks.filter(task => task.status === 'error').length;
          publish({ running: false, activeIds: [], progress: progress ? { ...progress, completed: tasks.filter(task => task.status === 'complete').length, failed, finishedAt: Date.now(), status: failed || state.error ? 'error' : token !== generation ? 'paused' : 'complete' } : null });
        }
      })();
      return run;
    },
  };
  // Serialize user mutations through persistence so a failed save cannot roll
  // back a later tab selection or another drama's episodes.
  const guarded = { ...api };
  for (const method of ['selectProject', 'createProject', 'renameProject', 'removeProject', 'import', 'remove', 'clear', 'retry','supplement']) {
    guarded[method] = async (...args) => {
      if (mutating) fail('正在保存剧目，请稍后再操作。');
      mutating = true;
      try { return await api[method](...args); }
      finally { mutating = false; }
    };
  }
  return guarded;
}
