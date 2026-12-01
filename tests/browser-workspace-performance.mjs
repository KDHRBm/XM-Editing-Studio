import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
const { chromium } = await import(process.env.XM_PLAYWRIGHT_MODULE || 'playwright');

test('production workspace keeps long scripts and music mounted across navigation', async t => {
  const roots = { before: '.generated/workspace-performance-before', after: 'app/dist/client' };
  const server = createServer(async (req, res) => {
    const [version, ...parts] = new URL(req.url, 'http://localhost').pathname.slice(1).split('/');
    if (!roots[version]) { res.writeHead(404); res.end(); return; }
    const relative = parts.join('/') || 'index.html';
    const target = path.resolve(roots[version], relative);
    if (!target.startsWith(path.resolve(roots[version]) + path.sep)) { res.writeHead(403); res.end(); return; }
    try { res.setHeader('Content-Type', relative.endsWith('.js') ? 'text/javascript' : relative.endsWith('.css') ? 'text/css' : 'text/html'); const data = await fs.readFile(target); res.end(relative === 'index.html' ? data.toString().replaceAll('/assets/', '/' + version + '/assets/') : data); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch({ headless: true, executablePath: process.env.XM_CHROME_PATH });
  t.after(() => browser.close());
  const measurements = {};
  for (const version of Object.keys(roots)) {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const script = Array(800).fill('[EN] JACK: I have returned.').join('\n');
      const draft = { script, title: '性能测试剧本', customKeywords: 'piano', durationSeconds: 90, segmented: true, segmentCount: 6, subtitleLanguage: 'en' };
      const tracks = Array.from({ length: 5000 }, (_, n) => ({ id: 'track-' + n, title: `Piano emotional score ${n}`, relativePath: `配乐/track-${n}.wav`, libraryId: 'fixture' }));
      const value = { analysis: { summary: '一段用于验证界面性能的剧情摘要', keywords: ['piano'] }, total: 5000, evaluated: 80, matches: [], segments: Array.from({ length: 6 }, (_, n) => ({ id: 'segment-' + n, title: '剧情 ' + n, summary: '情绪与配乐理由', keywords: ['piano'], startLine: 1 + n * 10, endLine: 10 + n * 10, matches: Array.from({ length: 8 }, (_, m) => ({ id: 'track-' + (4900 + n * 8 + m), title: 'Piano', reason: '中文配乐推荐理由', keywords: ['piano'] })) })) };
      localStorage.setItem('xiaoma.script-projects.v1', JSON.stringify({ activeId: 'fixture', projects: [{ id: 'fixture', draft, recommendation: { ...draft, value, revision: 'fixture', analyzer: 'gemini' } }], history: [] }));
      if (!localStorage.getItem('black-obsidian.appearance.v1')) {
        localStorage.setItem('black-obsidian.appearance.v1', JSON.stringify({ theme: 'ocean' }));
      }
      const listeners = new Set();
      window.testMetrics = { reads: 0, drag: 0, navigation: [], longTasks: [] };
      const firstWorkspacePaint = new MutationObserver(() => {
        if (!document.querySelector('.bos-script-input')) return;
        testMetrics.firstPreviewRows = document.querySelectorAll('.bos-english-lines p').length;
        firstWorkspacePaint.disconnect();
      });
      firstWorkspacePaint.observe(document, { childList: true, subtree: true });
      let catalog = { directories: [{ id: 'fixture', path: 'E:/测试音乐', count: 5000 }], tracks, revision: 'fixture', warning: '' };
      window.testRefresh = () => { catalog = { ...catalog, revision: 'new', tracks: [...tracks, { id: 'new', title: 'New piano song', relativePath: 'new.wav' }] }; listeners.forEach(fn => fn(catalog)); };
      window.blackObsidian = {
        getMusicLibrary: async () => { window.testMetrics.reads++; return structuredClone(catalog); },
        onMusicLibraryChanged: fn => { listeners.add(fn); return () => listeners.delete(fn); },
        prepareMusicDrag: async () => { window.testMetrics.drag++; return { ready: false }; },
      };
      new PerformanceObserver(list => { window.testMetrics.longTasks.push(...list.getEntries().map(e => ({ start: e.startTime, duration: e.duration }))); }).observe({ type: 'longtask' });
      document.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button) return;
        const start = performance.now();
        requestAnimationFrame(() => setTimeout(() => window.testMetrics.navigation.push({ label: button.textContent.trim().slice(0, 30), ms: performance.now() - start }), 0));
      }, true);
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/${version}/`);
    const workspace = page.locator('.sidebar button').filter({ hasText: '工作空间' });
    const providers = page.locator('.sidebar button').filter({ hasText: '模型与连接' });
    await workspace.click();
    await page.locator('.bos-script-input').waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.bos-english-lines p').length === 800);
    const scriptState = await page.evaluate(() => ({ length: document.querySelector('.bos-script-input').value.length, lines: document.querySelectorAll('.bos-english-lines p').length, warning: document.querySelector('.bos-script-warning')?.textContent }));
    console.log(version, scriptState, errors);
    assert.ok(scriptState.lines > 500, 'fixture must contain a long extracted subtitle list');
    const startReads = await page.evaluate(() => testMetrics.reads);
    await page.getByRole('tab', { name: /本地曲库/ }).click();
    await page.getByText('已收录 5000 首音乐 · 标题索引').waitFor();
    const audioSelector = version === 'before' ? '.bos-segment-card audio' : '.bos-library-search-results audio';
    await page.locator(audioSelector).first().waitFor();
    await page.evaluate(selector => { window.testTextarea = document.querySelector('.bos-script-input'); window.testAudio = document.querySelector(selector); }, audioSelector);
    const readsAfterOpen = await page.evaluate(() => testMetrics.reads);
    for (let n = 0; n < 4; n++) {
      await providers.click();
      await workspace.click();
      if (version === 'before') await page.getByRole('tab', { name: /本地曲库/ }).click();
      await page.getByText('已收录 5000 首音乐 · 标题索引').waitFor();
    }
    if (version === 'after') {
      assert.equal(await page.evaluate(() => testMetrics.firstPreviewRows), 32, 'the editor is mounted with the first screen of subtitles before rendering the remaining rows');
      const nav = page.locator('.sidebar .side-navigation');
      assert.deepEqual(await nav.locator('.nav-copy strong').allTextContents(), ['跑量剪辑流', '工作空间', '音乐', '音频克隆', 'JianYing-Ai-Pro', '对话', '国内 AI', '动画设置', '模型与连接', '本地部署']);
      assert.equal(await nav.locator('[aria-current="page"] .nav-copy small').textContent(), '我的创作与灵感');
      const resizer = page.getByRole('separator', { name: '调整左侧导航宽度' });
      assert.equal(await resizer.getAttribute('aria-valuenow'), '260');
      assert.equal(await page.evaluate(() => testMetrics.reads), readsAfterOpen, 'navigation must not transfer the entire catalog again');
      assert.equal(await page.evaluate(() => testTextarea === document.querySelector('.bos-script-input')), true);
      assert.equal(await page.evaluate(selector => testAudio === document.querySelector(selector), audioSelector), true);
      assert.equal(await page.getByRole('tab', { name: /本地曲库/ }).getAttribute('aria-selected'), 'true');
      const library = page.getByRole('tabpanel', { name: /本地曲库/ });
      assert.equal(await library.getByText(/历史使用音乐|分析配乐/).count(), 0);
      assert.equal(await library.locator('.bos-library-index').evaluate(node =>
        Boolean(node.compareDocumentPosition(document.querySelector('.bos-library-search')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
      await page.evaluate(() => testRefresh());
      await page.getByText('已收录 5001 首音乐 · 标题索引').waitFor();
      await page.locator('#bos-library-search-input').fill('New piano');
      await page.getByText('本地标题检索 · 1 首 · 可直接试听选用').waitFor();
      await providers.click();
      assert.equal(await page.locator('.bos-workspace').isVisible(), false);
      await workspace.click();
      assert.equal(await page.locator('#bos-library-search-input').inputValue(), 'New piano');
      await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.id === 'xm-reveal').map(a => a.finished.catch(() => {}))));
      assert.equal(await page.locator('.bos-workspace').evaluate(node => getComputedStyle(node).opacity), '1');
      assert.equal(await page.locator('.app-shell').getAttribute('data-bos-theme'), 'ocean');
      await page.screenshot({ path: '.generated/workspace-performance-after.png' });

      const motion = await page.evaluate(async () => {
        [...document.querySelectorAll('.sidebar button')].find(button => button.textContent.includes('模型与连接')).click();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const effect = document.querySelector('.main-content > .page-header').getAnimations()
          .find(animation => animation.id === 'xm-reveal')?.effect;
        if (!effect) return null;
        return {
          duration: effect.getTiming().duration,
          frames: effect.getKeyframes().map(({ opacity, translate }) => [opacity, translate]),
        };
      });
      assert.deepEqual(motion, { duration: 280, frames: [['0', '0px 6px'], ['1', '0px']] });
      await page.getByRole('button', { name: /展开主题/ }).click();
      await page.getByRole('tab', { name: '风格主题' }).click();
      await page.getByRole('searchbox', { name: '搜索主题' }).fill('青蓝工作台');
      await page.getByRole('button', { name: /青蓝工作台/ }).click();
      await page.reload();
      assert.equal(await page.locator('.app-shell').getAttribute('data-bos-theme'), 'atelier-signal-desk');
      await page.getByLabel('跑量配乐分析方式').waitFor();
      await page.getByRole('heading', { name: '历史使用音乐' }).waitFor();

      await page.setViewportSize({ width: 860, height: 680 });
      await workspace.click();
      const libraryTab = page.getByRole('tab', { name: /本地曲库/ });
      await page.getByRole('tab', { name: /字幕与生成/ }).press('ArrowRight');
      assert.equal(await libraryTab.getAttribute('aria-selected'), 'true');
      assert.equal(await libraryTab.evaluate(node => document.activeElement === node), true);
      await library.locator('#bos-library-search-input').waitFor();
      assert.equal(await page.locator('.main-scroll').evaluate(node => node.scrollWidth <= node.clientWidth), true);
      await page.screenshot({ path: '.generated/studio-desk-narrow.png' });

      const changes = await page.evaluate(async () => {
        const scroller = document.querySelector('.main-scroll');
        const tab = id => document.getElementById('xm-workspace-' + id + '-tab');
        const route = text => [...document.querySelectorAll('.sidebar button')].find(button => button.textContent.includes(text));
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        scroller.scrollTop = 360;
        const libraryTop = scroller.scrollTop;
        tab('script').click();
        await frame();
        scroller.scrollTop = 180;
        const scriptTop = scroller.scrollTop;
        tab('library').click();
        await frame();
        const restoredTab = scroller.scrollTop;
        route('模型与连接').click();
        await frame();
        const settingsTop = scroller.scrollTop;
        route('工作空间').click();
        await frame();
        const restoredPage = scroller.scrollTop;
        const targets = document.getAnimations().filter(item => item.id === 'xm-reveal')
          .map(item => item.effect.target.className);
        const restoredScript = await (async () => {
          tab('script').click();
          await frame();
          return scroller.scrollTop;
        })();
        return { libraryTop, scriptTop, restoredTab, settingsTop, restoredPage, targets, restoredScript };
      });
      assert(changes.libraryTop > 0 && changes.scriptTop > 0);
      assert.equal(changes.restoredTab, changes.libraryTop);
      assert.equal(changes.settingsTop, 0);
      assert.equal(changes.restoredPage, changes.libraryTop);
      assert.equal(changes.restoredScript, changes.scriptTop);
      assert.deepEqual(changes.targets.sort(), ['bos-top-stage-bar bos-workspace-stage-bar', 'page-header ']);
      const mainWidth = () => page.locator('.main-column').evaluate(node => node.getBoundingClientRect().width);
      const initialWidth = await mainWidth();
      await page.getByRole('button', { name: '展开快捷栏' }).click();
      assert.equal(await mainWidth(), initialWidth, 'the overlay does not resize the workspace');
      assert.equal(await page.locator('.app-shell').evaluate(node => getComputedStyle(node).transitionProperty), 'none');
      await page.getByRole('button', { name: '收起快捷栏' }).click();
      await libraryTab.click();

      await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.id === 'xm-reveal').map(a => a.finished.catch(() => {}))));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await providers.click();
      await workspace.click();
      await libraryTab.press('End');
      assert.equal(await page.getByRole('tab', { name: /任务队列/ }).getAttribute('aria-selected'), 'true');
      assert.equal(await page.evaluate(() => document.getAnimations().some(animation => animation.id === 'xm-reveal')), false);
    }
    measurements[version] = { startReads, ...(await page.evaluate(() => testMetrics)), errors };
    if (version === 'after') {
      await page.evaluate(() => localStorage.setItem('xm.layout.v1', JSON.stringify({ sidebarWidth: 180 })));
      await page.setViewportSize({ width: 450, height: 600 });
      await page.goto(`http://127.0.0.1:${server.address().port}/${version}/?floating=jianying`);
      await page.locator('.app-shell.xm-floating .bos-jy-float-header').waitFor();
      await page.getByLabel('草稿扫描模型').waitFor();
      await page.mouse.move(180, 180);
      assert.equal(await page.getByRole('separator', { name: '调整左侧导航宽度', includeHidden: true }).count(), 0, 'the workbench divider must not capture the pointer inside the floating panel');
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  await fs.writeFile('.generated/workspace-performance.json', JSON.stringify(measurements, null, 2));
  console.log(JSON.stringify(measurements));
});
