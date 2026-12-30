import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

// Against the built client, with an isolated browser and no connection to real drafts.
test('Jianying MCP tab, search, paging, confirmation and reconnect', {
  skip: process.env.XM_PLAYWRIGHT ? false : 'Set XM_PLAYWRIGHT to the local Playwright entry point'
}, async t => {
  const {chromium} = await import(pathToFileURL(process.env.XM_PLAYWRIGHT).href);
  const browser = await chromium.launch({executablePath:process.env.XM_CHROME, headless:true});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1436,height:950}});
  const errors = [];
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
  const root = path.resolve(process.env.XM_CLIENT_DIR || 'app/dist/client');
  await page.route('**/*', async route=>{
    const u = new URL(route.request().url());
    const file = path.resolve(root,'.'+u.pathname);
    if (u.origin !== 'https://xm.local' || !file.startsWith(root+path.sep) || u.pathname.startsWith('/api/')) return route.abort();
    try { await route.fulfill({path:file}); } catch { await route.abort(); }
  });
  await page.addInitScript(()=>{
    const meta = {version:'0.8.122',toolCount:30};
    const projects = Array.from({length:11},(_,n)=>({id:'p'+n,name:'山河 第'+(n+1)+'集',updatedAt:1798490297000-n*3000000}));
    let current = 0;
    const state = ()=>({...meta, ready:true, projectId:projects[current].id.toUpperCase(), projectName:projects[current].name, timelineName:'主时间线',durationUs:231066666});
    window.requests=[];
    window.cutRequests=[];
    let listener;
    window.blackObsidian = {
      onLocalCutProgress:fn=>{listener=fn;return ()=>{listener=null;};},
      localCut:async (action,input)=>{
        window.cutRequests.push({action,input});
        if(action==='pick') return {id:'source1',name:'待剪视频.mp4',duration:22,hasAudio:true,width:1920,height:1080};
        if(action==='analyze') {
          listener({id:'source1',action:'analyze',percent:68});
          return {silence:[[9,11]],black:[]};
        }
        if(action==='render') return {duration:input.ranges.reduce((a,[s,e])=>a+e-s,0)/input.speed,path:'example.mp4'};
        throw new Error('Unexpected call '+action);
      },
      localCutPlan:async input=>{
        window.cutRequests.push({action:'plan',input});
        if(input.provider==='qwen') return new Promise((resolve,reject)=>{window.stopTest=()=>reject(new Error('cancelled'));});
        return {speed:1.2};
      },
      cancelLocalCutPlan:async ()=>window.stopTest(),
      getMusicLibrary:async()=>({tracks:[],directories:[],revision:'test'}),
      jianyingMcp:async p=>{
        window.requests.push(p);
        if (window.failure) throw new Error('连接已断开');
        if (p.action==='status') return meta;
        if (p.action==='state') return state();
        if (p.action==='list') {
          const rows = projects.filter(x=>x.name.includes(p.query));
          const offset = p.cursor==='page2' ? 10 : 0;
          return {...meta,projects:rows.slice(offset,offset+p.pageSize),totalMatched:rows.length,
            hasMore:rows.length>offset+10,nextCursor:'page2'};
        }
        if (p.action==='open' && p.projectId==='p1') {
          if (!p.confirmationId) return {...meta,needsConfirmation:true,confirmationId:'one'};
          if (p.confirmationId==='one') { current=1; return state(); }
        }
        throw new Error('Unexpected operation');
      }
    };
  });
  const view = page.locator('section.xm-mcp');
  const nav = page.locator('.sidebar button').filter({hasText:'剪映 MCP'});
  const button = name=>view.getByRole('button',{name,exact:true});
  const shot = async name=>{
    if(process.env.XM_MCP_SCREENSHOTS) await page.screenshot({path:path.join(process.env.XM_MCP_SCREENSHOTS,name+'.png'),animations:'disabled'});
  };
  const calls = ()=>page.evaluate(()=>window.requests);
  try {
    await page.goto('https://xm.local/index.html');
    await nav.waitFor();
    assert.deepEqual(await calls(),[]);
    await nav.click();
    await view.getByText('连接器已连接').waitFor();
    assert.deepEqual(await calls(),[{action:'status'}]);
    await button('读取草稿').click();
    await view.getByText(/00:03:51/).waitFor();
    assert.equal(await view.locator('tbody tr').count(),10);
    assert.match(await view.locator('tr[aria-current]').innerText(), /第1集/);
    await shot('mcp-desktop');
    await button('下一页').click();
    await view.getByText('第 2 页').waitFor();
    assert.equal((await calls()).at(-1).cursor,'page2');
    await button('上一页').click();
    await view.getByText('第 1 页').waitFor();
    const input = view.getByRole('searchbox');
    await input.fill(' 山河 第2集 ');
    await input.press('Enter');
    await button('查看全部').waitFor();
    assert.equal(await view.locator('tbody tr').count(),1);
    await input.fill('未命中');
    await button('搜索').click();
    await view.getByText('未找到匹配的草稿').waitFor();
    await button('查看全部').click();
    await button('打开 山河 第2集').click();
    await view.getByRole('alertdialog').waitFor();
    await button('取消').click();
    assert.equal((await calls()).filter(x=>x.action==='open').length,1);
    await button('打开 山河 第2集').click();
    await button('确认切换').click();
    await view.locator('tr[aria-current]').getByText('山河 第2集').waitFor();
    assert.deepEqual((await calls()).at(-1),{action:'open',projectId:'p1',confirmationId:'one'});
    await page.setViewportSize({width:1024,height:710});
    await nav.click();
    await shot('mcp-small');
    assert.ok(await view.evaluate(el=>el.scrollWidth <= el.clientWidth+1));
    await page.evaluate(()=>window.failure=true);
    await button('打开 山河 第1集').click();
    await view.getByRole('alert').waitFor();
    assert.equal(await view.locator('tr[aria-current]').count(),0);
    await button('检测连接').click();
    await view.getByText('连接器未连接').waitFor();
    await page.evaluate(()=>window.failure=false);
    await button('检测连接').click();
    await view.getByText('连接器已连接').waitFor();
    await button('读取工程').click();
    await view.getByText(/00:03:51/).waitFor();
    await page.locator('.sidebar button').filter({hasText:'工作空间'}).click();
    await view.waitFor({state:'hidden'});
    await nav.click();
    await view.locator('tr[aria-current]').getByText('山河 第2集').waitFor();
    const cuts = page.locator('section.xm-cut');
    const choose = name=>cuts.getByRole('button',{name,exact:true}).click();
    await page.getByRole('button',{name:'指令剪辑',exact:true}).click();
    assert.equal(await cuts.getByRole('button',{name:'预览方案'}).isDisabled(),true);
    await choose('选择视频');
    await choose('去掉开头2秒');
    await choose('删除超过1秒的静音');
    await choose('预览方案');
    await cuts.getByText(/保留 2 段/).waitFor();
    assert.equal(await page.evaluate(()=>window.cutRequests.some(x=>x.action==='render')),false);
    await shot('cut-small');
    await choose('确认并导出 MP4');
    await cuts.getByText('example.mp4').waitFor();
    assert.deepEqual(await page.evaluate(()=>window.cutRequests.at(-1).input.ranges),[[2,9.08],[10.92,22]]);
    await choose('公司 DSH');
    assert.equal(await cuts.locator('.xm-cut-result').count(),0);
    await cuts.getByRole('textbox').fill('全片加速到1.2倍');
    await choose('发送至公司 DSH 并预览');
    await cuts.getByText(/保留 1 段/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.cutRequests.at(-1).input),{provider:'dsh',instruction:'全片加速到1.2倍',duration:22,hasAudio:true});
    await page.setViewportSize({width:1450,height:960});
    await shot('cut-desktop');
    await choose('本地千问');
    await choose('预览方案');
    await choose('停止');
    await cuts.getByRole('button',{name:'预览方案'}).waitFor();
    assert.equal(await cuts.locator('.xm-cut-result').count(),0);
    await page.getByRole('button',{name:'草稿管理',exact:true}).click();
    await view.locator('tr[aria-current]').getByText('山河 第2集').waitFor();
    assert.deepEqual(errors,[]);
  } catch(e) {
    await shot('failure');
    console.log(errors);
    throw e;
  }
});
