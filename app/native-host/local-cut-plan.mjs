import { cutMessages, parseCutSpec } from '../shared/local-cut.mjs';
import { readLocalModelSettings } from '../shared/local-model-settings.mjs';
import { throwIfAborted, withAbortScope } from '../shared/request-abort.mjs';

async function askQwen(invoke, nativeFetch, messages, signal) {
  const status = await invoke('local-model-action', { action:'status' });
  throwIfAborted(signal);
  const model = ['qwen3.5:4b', 'qwen3.5:9b'].find(name => status?.models?.includes(name));
  if (!status?.runtimeInstalled || !model) throw new Error('请在「本地部署」安装运行环境并下载千问 4B 或 9B。');
  if (status.analysisActive) throw new Error('本地模型正在分析，请等待完成后再试。');
  const settings = readLocalModelSettings();
  // The host maps this loopback address to its own Ollama process, disallowing proxies and redirects.
  const response = await nativeFetch('http://127.0.0.1:11435/api/chat', {
    signal, method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model, messages, stream:false, think:false, format:'json',
      options:{ num_ctx:settings.contextTokens, num_predict:settings.outputTokens, temperature:0 }
    })
  });
  if (!response.ok) throw new Error('本地千问请求失败（' + response.status + '），请在「本地部署」检查服务。');
  const data = await response.json();
  if (data?.done_reason === 'length') throw new Error('千问回复过长，请缩短指令或提高本地模型的输出上限。');
  if (!data?.message?.content) throw new Error('未收到本地千问的剪辑方案，请重试。');
  return data.message.content;
}

export function createLocalCutPlanner({ analysis, invoke, nativeFetch, scanning }) {
  let current;
  async function plan({ provider, instruction, duration, hasAudio } = {}) {
    if (current || scanning() || analysis.snapshot()) throw new Error('请先完成或中断当前分析或扫描任务。');
    if (!['qwen', 'dsh'].includes(provider)) throw new Error('请选择本地千问或公司 DSH。');
    if (typeof instruction !== 'string' || !instruction.trim() || !Number.isFinite(duration) || duration <= 0 || typeof hasAudio !== 'boolean') {
      throw new Error('请选择视频并填写剪辑指令。');
    }
    const messages = cutMessages({ instruction:instruction.trim(), duration, hasAudio });
    const task = { id:crypto.randomUUID(), provider, controller:new AbortController() };
    current = task;
    const { signal } = task.controller;
    try {
      let raw;
      if (provider === 'dsh') {
        const config = await invoke('web-ai-action', { provider, action:'config' });
        throwIfAborted(signal);
        if (!config?.entryUrl) throw new Error('请先在「国内 AI」选择公司 DSH，保存公司入口并完成飞书登录。');
        raw = await analysis.runCut(task.id, messages);
      } else {
        raw = await withAbortScope({ timeoutMs:720000, signals:[signal] },
          localSignal => askQwen(invoke, nativeFetch, messages, localSignal));
      }
      throwIfAborted(signal);
      return parseCutSpec(raw, duration);
    } finally { if (current === task) current = null; }
  }
  async function cancel() {
    const task = current;
    if (!task) return;
    task.controller.abort(new Error('已停止解析剪辑指令。'));
    if (task.provider === 'dsh' && analysis.snapshot()?.id === task.id) await analysis.action(task.id, 'cancel');
  }
  return { plan, cancel, active: () => !!current };
}
