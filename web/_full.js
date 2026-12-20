
const store = {};
function mkEl(){ return { style:{}, classList:{add(){},remove(){},toggle(){},contains(){return false}}, addEventListener(){}, set innerHTML(v){this._h=v}, get innerHTML(){return this._h||''}, appendChild(){}, querySelector(){return mkEl()}, querySelectorAll(){return {forEach(){}}}, dataset:{} }; }
globalThis.document = {
  querySelector: (s)=> (store[s] ||= mkEl()),
  querySelectorAll: (s)=> ({ forEach(){} }),
  addEventListener(){}, body:{classList:{add(){},remove(){},toggle(){}}},
};
globalThis.window = { addEventListener(){}, matchMedia:()=>({matches:false}) };
globalThis.localStorage = { getItem(){return null}, setItem(){}, removeItem(){} };
globalThis.location = { search:'', href:'' };
globalThis.fetch = async ()=>({ok:true, json:async()=>({}), text:async()=>''});
globalThis.EventSource = class { constructor(){ setTimeout(()=>{},0) } };
process.on('unhandledRejection', ()=>{});

const $ = s => document.querySelector(s);
let ME = null;

async function boot(){
  const r = await fetch('/api/me');
  if (r.status === 401){ $('#gate').classList.add('on'); return; }
  ME = await r.json();
  document.body.classList.remove('locked');
  $('#userName').textContent = ME.name;
  $('#userRole').textContent = ME.role + (ME.canApprove ? ' · 可审批' : ' · 只能发起');
  $('#avatar').textContent = ME.name.slice(0,1);
  $('#gate').classList.remove('on');
  $('#copyChart').onclick = async () => {
  const txt = [
    '读路径（Day1 网关 → Day2 日志 → Day3 代码 → Day4 护栏）',
    '① 接入检查：Bearer 鉴权 · 令牌桶限流 + 并发队列 · 幂等键',
    '② 选路：别名 general → provider:model（priority / weight）',
    '③ 重拼 body：只拷白名单字段，多传的字段收下不转发',
    '④ 发上游 + 错误分类：401 不重试｜429 退避｜5xx 换路由｜超时=结果未知｜已吐字→止损 partial',
    '⑤ 记账：calls · tokens · cached_tokens · cost',
    '⑥ 返回封装：model 改回别名 · 错误体统一 · SSE + [DONE]',
    '',
    '工具调用前两道闸：策略(read放行/write转审批/plan拒写) + 预算(轮数≤30→工具≤60→重复≤2→token→花费→时长)',
    'log_search：from/to·code·level·trace_id·keyword·limit/offset → 摘要+行号+trace+next_offset',
    'code_search：pattern / symbol+kind(def|call|test) / glob / context；code_read：path·from·lines·mode=block',
    '',
    '写路径（Day5）：ticket_create → 建单 pending(指纹) → 循环停 → 人审批 → claim(pending→executing) → 执行 handler → consumed',
    '边缘：再批 ALREADY_CONSUMED ｜ 参数改 HASH_MISMATCH ｜ 超时 EXPIRED ｜ 失败留 executing 待对账',
  ].join('\n');
  try{
    await navigator.clipboard.writeText(txt);
    const b = $('#copyChart'); const old = b.textContent; b.textContent = '已复制'; setTimeout(() => b.textContent = old, 1200);
  }catch(e){ $('#copyChart').textContent = '复制失败'; }
};


const FNODES = {
  user: { tag:"入口", title:"用户：客户反馈", html:`
    <div class="fsec">客服把客户的原话丢进来（企业微信 / 工单），前端附一个 <code>sessionId</code>。</div>
    <div class="fsec"><b>这一层不做推理</b>：模型拿到的是原话，不是已经整理好的结构化字段——所以工具必须有"先收窄再细看"的能力。</div>`,
    src:"web/index.html → POST /api/triage（SSE）· 会话历史 HISTORY 60 条" },

  loop: { tag:"控制流", title:"Loop（pi runAgentLoop）", html:`
    <div class="fsec"><b>一轮 = 一次模型请求 + 它发起的工具调用</b>。模型只决定"下一步调什么"，能不能调、调几次、花多少钱由循环外的代码判。</div>
    <div class="fsec">终止方式：模型不出 tool_calls（自然收尾）→ <code>COMPLETED</code>；被闸 2 拦 → 带 <code>stopCode</code>；写操作转审批 → <code>AWAITING_APPROVAL</code>。</div>
    <div class="fsec">我们踩过的坑：提示词不写顺序时，模型凭空猜函数名，19 次工具调用全打空；改成"先用日志原话找文件，再按看到的函数名精确查"后降到 8 次。</div>`,
    src:"src/web-server.ts · src/budget-guard.ts · src/day3-agent.ts" },

  gw: { tag:"Day1 · 网关", title:"网关：一次模型调用（六步）", html:`
    <div class="fsec"><b>① 接入检查</b> Bearer 鉴权 · 令牌桶限流 + 并发队列 · 幂等键<br>
    <b>② 选路</b> 别名 general → provider:model（priority / weight）<br>
    <b>③ 重拼 body</b> 只拷白名单字段，客户端多传的 stream_options/store 收下不转发<br>
    <b>④ 发上游 + 错误分类</b> 401/403 不重试 ｜ 429 带 Retry-After 退避 ｜ 5xx 换下一条路由 ｜ 超时=结果未知 ｜ 已开始吐字 → 止损 + partial<br>
    <b>⑤ 记账</b> calls · tokens · cached_tokens · cost → <code>/v1/usage</code><br>
    <b>⑥ 返回封装</b> model 改回别名 · 错误体统一 · SSE + [DONE]</div>
    <div class="fsec">为什么单独一层：重试、降级、记账只在这一层发生；上层 agent 不关心厂商差异。</div>`,
    src:"llm-gateway/app/services/gateway.py · gateway.yaml（base_url 不带 /v1）" },

  tc: { tag:"控制流", title:"模型返回 tool_calls", html:`
    <div class="fsec">一次响应可能带多个工具调用；<b>每一个</b>都要过下一关，先过的先执行。</div>
    <div class="fsec">模型看到的只有 <code>name / description / parameters</code>；<code>permission / risk / timeout / audit_fields</code> 留在 Runtime——一份定义，两个视图。</div>`,
    src:"src/tools/*.ts 的 *Definition（模型视图 vs Runtime 视图）" },

  gate: { tag:"Day4 · 护栏", title:"beforeToolCall：两道闸", html:`
    <div class="fsec"><b>闸1 策略</b> read → 放行 ｜ write → 转审批 ｜ plan 模式下 write → <code>PLAN_MODE_DENIED</code></div>
    <div class="fsec"><b>闸2 预算</b> 轮数≤30 → 工具≤60 → 同参数重复≤2 → token → 花费 → 墙钟时长（顺序固定，先判便宜的）</div>
    <div class="fsec">触发 ⇒ 返回 <code>{block:true, reason, terminate}</code>：工具不执行，错误结果回给模型，本批结束即停。<br>
    重复指纹 = <code>sha256(工具名 + 按键名排序后的参数)</code>——参数顺序不同、内容相同也算一次。</div>
    <div class="fsec"><b>为什么放这里</b>：拦在工具执行前，副作用不会发生；放模型调用前则要多发一次请求才知道要调什么。</div>`,
    src:"src/budget-guard.ts · src/policy.ts · Hermes 参照：max_turns 150、失败 2/3/2 警告、5/8/5 停（hard_stop 默认关）" },

  read: { tag:"Day2 / Day3 / wiki", title:"只读工具（直通）", html:`
    <div class="fsec"><b>log_search</b>（Day2）入参 <code>from/to · code · level · trace_id · keyword · limit/offset</code>；先收窄：时间窗 + 错误码（session 49 条 → SESSION_EXPIRED 37 条）；出参 摘要 + 带行号原文 + <code>next_offset</code>；手机号/token 脱敏。</div>
    <div class="fsec"><b>code_search / code_read</b>（Day3）<code>pattern</code> 找候选 → <code>symbol + kind(def|call|test)</code> 定位置 → <code>mode=block</code> 按缩进取整段（3 万行取一个函数：20 行 vs 261 行）→ 每处带 <code>revision</code>；路径越界 <code>PATH_ESCAPE</code>。</div>
    <div class="fsec"><b>wiki_lookup</b>（业务场景层）——<b>它也是这一层的只读工具，和 log/code 并列，不是"日志之后再查"</b>。由模型决定何时用：遇到"这次改动落在哪个页面 / 哪条链路 / 被哪个配置控制 / 影响谁"这类业务事实时，先用 <code>query</code> 做 BM25 场景路由，再 <code>level=links</code> 看入口链路、<code>deps</code> 看波及面。</div>
    <div class="fsec">它返回 <code>commit + confidence</code>：与当前仓库 <code>revision</code> 不一致 ⇒ <b>STALE</b>，必须回 <code>code_read</code> 核验——<b>读到了知识 ≠ 核实了实现</b>，两个完成条件。</div>`,
    src:"src/tools/log-search.ts · src/tools/code-search.ts · src/tools/wiki-lookup.ts · fixtures/wiki/*.md" },

  write: { tag:"Day5 · 写操作", title:"写工具：ticket_create", html:`
    <div class="fsec">定义里 <code>risk = write</code>，闸 1 不直接执行，转去建审批单——<b>模型自己永远执行不了写操作</b>。</div>
    <div class="fsec">入参：标题一句话、详情（现象 + 证据）、级别 P0–P3。</div>`,
    src:"src/tools/ticket-create.ts（permission/risk/timeout/audit_fields 只在 Runtime 视图）" },

  appr: { tag:"Day5 · HITL", title:"审批单 pending", html:`
    <div class="fsec">字段：单号 / <code>run_id</code> / 工具名+版本 / 参数 / <b>参数指纹</b> <code>sha256(工具名+排序参数)</code> / 风险 / 原因 / <code>status</code> / 过期时间 / 发起人。</div>
    <div class="fsec">建单后<b>本次调用不执行</b>，循环以 <code>AWAITING_APPROVAL</code> 停下；状态落 <code>data/approvals.json</code>，聊天里的卡片只是展示位——状态独立于聊天。</div>
    <div class="fsec">权限：客服 <code>cs</code> 能看不能批（服务端 403），<code>sre / admin</code> 才能批；未登录 401。</div>`,
    src:"src/approval-store.ts · src/policy.ts · 课程 3-1 p.34–35（人机节点 → HITL）、3-7 p.8–9（ticket + decide，带 actor/roles）" },

  exec: { tag:"Day5 · 执行", title:"服务端执行：claim 原子领取", html:`
    <div class="fsec"><code>claim()</code> 一步完成「读 → 判 pending → 写 executing」，并发时只有一个请求抢到，另一个拿 <code>ALREADY_CONSUMED / IN_PROGRESS</code>。多进程写成 <code>UPDATE … WHERE id=? AND status='pending'</code>，影响 1 行=抢到。</div>
    <div class="fsec">执行前复核：参数指纹是否一致（防 TOCTOU）、是否过期。</div>
    <div class="fsec">失败<b>停在 executing 不回 pending</b>：结果未知时宁可人工对账，也不自动重放。</div>`,
    src:"src/approve.ts · src/approval-store.ts" },

  ticket: { tag:"交付", title:"工单落库 tickets.jsonl", html:`
    <div class="fsec">成功 → <code>consumed</code>，写 <code>data/tickets.jsonl</code>；批准/拒绝都进 <code>data/audit.jsonl</code>（谁、什么时候、对哪张单、结果）。</div>
    <div class="fsec">边缘码：重复批 <code>ALREADY_CONSUMED</code> ｜ 参数被改 <code>HASH_MISMATCH</code> ｜ 超时 <code>EXPIRED</code>。</div>`,
    src:"data/tickets.jsonl · data/audit.jsonl · data/approvals.json" },

  concl: { tag:"输出", title:"结论：证据清单", html:`
    <div class="fsec">结论必须带证据：日志 <code>文件:行</code>、代码 <code>文件:行</code> + <code>revision</code>、wiki 的 <code>commit</code>。</div>
    <div class="fsec"><b>查不到就写查不到</b>——不猜。证据不够时转人工，而不是硬圆。</div>`,
    src:"src/web-server.ts 的系统提示 · eval 断言 mustNotMatch（防编造证据）" },

  eval: { tag:"Day6 / Day7 · 评测", title:"评测闭环（离线回归）", html:`
    <div class="fsec">真实仓库 <code>psf/requests</code> + 注入 3 个 bug，<b>标准答案来自仓库自带 pytest</b>；四条断言打 0/1；按场景分开算（locate / no-bug / readonly / wiki）；失败打归因码 → <code>pending-review.jsonl</code> → 回填用例。</div>
    <div class="fsec">归因码决定改哪里：<code>WRONG_FILE</code> 改检索顺序 ｜ <code>FABRICATED_EVIDENCE</code> 加硬规则 ｜ <code>NO_EARLY_STOP</code> 收紧轮数 ｜ <code>TOOL_GAP</code> 补工具。</div>
    <div class="fsec">改前改后各跑一遍比：分场景通过率不降、token 不涨、撞上限不升，才留。</div>`,
    src:"eval/cases-v2.json（version + changelog）· src/eval-run.ts · eval/report-v2.json" }
};

function showFlow(id){
  const n = FNODES[id]; if(!n) return;
  document.querySelectorAll('#flowSvg .fnode').forEach(g => g.classList.toggle('on', g.dataset.id === id));
  const el = $('#flowDetail');
  el.innerHTML = `<span class="ftag ${id==='write'||id==='appr'||id==='exec'||id==='ticket'?'w':''}">${n.tag}</span>
    <h3>${n.title}</h3>${n.html}
    <div class="fsrc">出处：${n.src}</div>`;
}
document.querySelectorAll('#flowSvg .fnode').forEach(g => g.addEventListener('click', () => showFlow(g.dataset.id)));
showFlow('read');

loadApprovals(); loadTickets(); loadRuns(); loadHistory();
}

$('#lgo').onclick = async () => {
  const user = $('#luser').value.trim(), pass = $('#lpass').value;
  const r = await fetch('/api/login', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ user, pass })});
  const j = await r.json();
  if (!j.ok){ $('#lerr').textContent = j.error || '登录失败'; return; }
  location.reload();
};
document.querySelectorAll('.accounts button').forEach(b => b.onclick = () => {
  $('#luser').value = b.dataset.u; $('#lpass').value = b.dataset.p; $('#lerr').textContent = '';
});
$('#lpass').addEventListener('keydown', e => { if (e.key === 'Enter') $('#lgo').click(); });
$('#logoutBtn').onclick = async () => { await fetch('/api/logout', {method:'POST'}); location.reload(); };
const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const t = () => new Date().toLocaleTimeString('zh-CN', {hour12:false});

// 导航
document.querySelectorAll('.navv button').forEach(b => b.onclick = () => {
  document.querySelectorAll('.navv button').forEach(x => x.classList.toggle('sel', x === b));
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('on', p.id === 'page-' + b.dataset.page));
  document.querySelector('.main').classList.toggle('no-rail', b.dataset.page !== 'run');
  if (b.dataset.page === 'approvals') loadApprovals();
  if (b.dataset.page === 'tickets') loadTickets();
  if (b.dataset.page === 'runs') loadRuns();
});

async function health(){
  try{
    const j = await (await fetch('/api/health')).json();
    $('#gwPill').className = 'pill ' + (j.gateway === 'ok' ? 'on' : 'off');
    $('#gwTxt').textContent = '网关 ' + j.gateway;
    $('#busyPill').className = 'pill ' + (j.busy ? 'busy' : '');
    $('#busyTxt').textContent = j.busy ? '运行中' : '空闲';
  }catch(e){}
}
health(); setInterval(health, 4000);

const chat = $('#chat');
const inner = $('#chatInner');
const input = $('#input');
input.addEventListener('input', () => {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 132) + 'px';
});
document.querySelectorAll('.chip-btn').forEach(b => b.onclick = () => { input.value = b.dataset.q; send(); });

/* ---- 极简 markdown：标题 / 代码块 / 行内 code / 粗体 / 有序无序列表 / 分隔线 ---- */
function md(src){
  const es = s => s.replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
  const inline = s => es(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

  // 中文句号后紧跟标题的，先拆行
  src = String(src ?? '').replace(/([。！？；：])\s*(#{1,4})\s/g, '$1\n\n$2 ');

  const out = [];
  let para = [], list = null, pre = null, tbl = null;

  const flushPara = () => { if (para.length){ out.push('<p>' + inline(para.join(' ')) + '</p>'); para = []; } };
  const closeList = () => { if (list){ out.push(`</${list}>`); list = null; } };
  const openList = (tag) => { closeList(); out.push(`<${tag}>`); list = tag; };

  const cells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  const isSep = (row) => /^[\s|:-]+$/.test(row) && row.includes('-');
  const flushTable = () => {
    if (!tbl) return;
    const rows = tbl.filter(r => r.trim());
    tbl = null;
    if (!rows.length) return;
    let html = '<table>';
    let body = rows;
    if (rows.length > 1 && isSep(rows[1])){
      html += '<thead><tr>' + cells(rows[0]).map(c => `<th>${inline(c)}</th>`).join('') + '</tr></thead>';
      body = rows.slice(2);
    }
    html += '<tbody>';
    for (const r of body){
      html += '<tr>' + cells(r).map(c => `<td>${inline(c)}</td>`).join('') + '</tr>';
    }
    html += '</tbody></table>';
    out.push(html);
  };

  for (const raw of src.split('\n')){
    const line = raw.replace(/\s+$/, '');

    if (line.trimStart().startsWith('```')){
      if (pre === null){ flushPara(); closeList(); flushTable(); pre = []; }
      else { out.push('<pre><code>' + es(pre.join('\n')) + '</code></pre>'); pre = null; }
      continue;
    }
    if (pre !== null){ pre.push(raw); continue; }
    if (/^\s*\|/.test(line)){
      flushPara(); closeList();
      if (!tbl) tbl = [];
      tbl.push(line);
      continue;
    }
    flushTable();

    if (!line.trim()){ flushPara(); closeList(); continue; }

    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h){ flushPara(); closeList(); const n = h[1].length; out.push(`<h${n}>${inline(h[2])}</h${n}>`); continue; }

    if (/^-{3,}$/.test(line.trim())){ flushPara(); closeList(); out.push('<hr>'); continue; }

    const ulm = line.match(/^\s*[-*]\s+(.*)$/);
    if (ulm){ flushPara(); if (list !== 'ul') openList('ul'); out.push('<li>' + inline(ulm[1]) + '</li>'); continue; }

    const olm = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (olm){ flushPara(); if (list !== 'ol') openList('ol'); out.push('<li>' + inline(olm[1]) + '</li>'); continue; }

    if (list){ closeList(); }
    para.push(line);
  }
  if (pre !== null) out.push('<pre><code>' + es(pre.join('\n')) + '</code></pre>');
  flushTable(); flushPara(); closeList();
  return out.join('\n');
}

/* ---- 粘性滚动：只有本来就在底部才跟着滚 ---- */
let stick = true;
const jump = $('#jump');
function atBottom(){ return chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80; }
chat.addEventListener('scroll', () => { stick = atBottom(); jump.classList.toggle('on', !stick && running); });
function maybeScroll(){ if (stick) chat.scrollTop = chat.scrollHeight; }
jump.onclick = () => { stick = true; chat.scrollTop = chat.scrollHeight; jump.classList.remove('on'); };

function addUser(text){
  const el = document.createElement('div');
  el.className = 'msg me';
  el.innerHTML = `<div class="av">你</div><div class="bubble"><div class="who">${t()}</div>${esc(text)}</div>`;
  inner.appendChild(el);
  maybeScroll();
}

let ITEMS = null;   // 当前这条 AI 消息的 items 容器

function addMessage(){
  const el = document.createElement('div');
  el.className = 'msg';
  el.innerHTML = `<div class="av">AI</div><div class="bubble"><div class="who">分诊 agent · ${t()}</div><div class="items"></div></div>`;
  inner.appendChild(el);
  maybeScroll();
  ITEMS = el.querySelector('.items');
  return { msg: el, items: ITEMS, bubble: el.querySelector('.bubble') };
}

function textItem(){
  const d = document.createElement('div');
  d.className = 'item text md';
  ITEMS.appendChild(d);
  return d;
}

let group = null, groupCount = 0;
function ensureGroup(){
  if (group) return group;
  group = document.createElement('div');
  group.className = 'tgroup collapsed';
  group.innerHTML = `<div class="gh"><span class="arrow">▾</span><span class="ght">正在执行 · <b>0</b> 次工具</span><span style="margin-left:auto" class="st"><i class="live"></i>运行中</span></div><div class="rows"></div>`;
  group.querySelector('.gh').onclick = () => {
    group.classList.toggle('collapsed');
    group.dataset.userOpen = group.classList.contains('collapsed') ? '' : '1';
  };
  (ITEMS || inner).appendChild(group);
  groupCount = 0;
  return group;
}
function addTool({tool, args, risk}){
  const g = ensureGroup();
  groupCount += 1;
  const t = g.querySelector('.ght');
  if (!g.dataset.done) t.innerHTML = `正在执行 · <b>${groupCount}</b> 次工具`;
  const row = document.createElement('div');
  row.className = 'trow';
  row.innerHTML = `<span class="chip ${risk === 'write' ? 'write' : ''}" style="font-size:10px;padding:0 5px">${risk}</span>
    <span style="color:var(--ink2);flex:0 0 auto">${esc(tool)}</span>
    <span class="cmd">${esc(JSON.stringify(args ?? {}))}</span>
    <span class="st">运行中</span><div class="detail"></div>`;
  row.onclick = () => row.classList.toggle('open');
  g.querySelector('.rows').appendChild(row);
  g.querySelector('.rows').scrollTop = g.querySelector('.rows').scrollHeight;
  maybeScroll();
  return row;
}

function addApprovalCard(id, summary, hash){
  const el = document.createElement('div');
  el.className = 'apv';
  el.innerHTML = `
    <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap">
      <span class="chip write" data-status>pending</span>
      <span class="mono">${id}</span>
      <span class="mono">指纹 ${hash}…</span>
    </div>
    <div style="font-weight:600; margin:5px 0 2px">${esc(summary)}</div>
    <div class="hint" data-note>写操作，这一步不执行，等审批人确认</div>
    <div style="display:flex; gap:8px; margin-top:8px" data-actions></div>`;
  const actions = el.querySelector('[data-actions]');
  const status = el.querySelector('[data-status]');
  const note = el.querySelector('[data-note]');

  if (!ME || !ME.canApprove){
    note.textContent = '当前角色无审批权限（需要 approver）';
  } else {
    const ok = document.createElement('button'); ok.className = 'ok'; ok.textContent = '批准并执行';
    const no = document.createElement('button'); no.className = 'no'; no.textContent = '拒绝';
    ok.onclick = async () => {
      ok.disabled = no.disabled = true;
      const r = await fetch(`/api/approvals/${id}/approve`, {method:'POST'});
      const j = await r.json();
      if (j.ok){
        status.className = 'chip ok'; status.textContent = 'consumed';
        note.textContent = `已执行 · 工单 ${j.result?.ticket_id ?? ''}`;
        actions.innerHTML = '';
        loadApprovals(); loadTickets();
      } else {
        status.className = 'chip err'; status.textContent = j.code || 'ERROR';
        note.textContent = j.message || j.error || '执行失败';
      }
    };
    no.onclick = async () => {
      ok.disabled = no.disabled = true;
      await fetch(`/api/approvals/${id}/deny`, {method:'POST'});
      status.className = 'chip err'; status.textContent = 'denied';
      note.textContent = '已拒绝，本步不执行';
      actions.innerHTML = '';
      loadApprovals();
    };
    actions.append(ok, no);
  }

  (ITEMS || inner).appendChild(el);
  maybeScroll();
}

function addMeta(run){
  const el = document.createElement('div');
  el.className = 'meta';
  const cls = run.stop === 'COMPLETED' ? 'ok' : (run.stop === 'AWAITING_APPROVAL' ? 'warn' : '');
  el.innerHTML = `<span class="pill stop ${cls}">${esc(run.stop)}</span>
    <span class="pill">${run.turns} 轮</span>
    <span class="pill">${run.toolCalls} 次工具</span>
    <span class="pill">${run.tokens} tokens</span>
    <span class="pill">${(run.durationMs/1000).toFixed(1)}s</span>`;
  inner.appendChild(el);
  maybeScroll();
}

// 右栏仪表
function resetMeters(){ setMeters({tools:0, turns:0, tokens:0, ms:0}); }
function setMeters({tools, turns, tokens, ms}){
  $('#mTools').textContent = `${tools} / 60`;
  $('#mTurns').textContent = `${turns} / 30`;
  $('#mTok').textContent = String(tokens);
  $('#mTime').textContent = (ms/1000).toFixed(1) + 's';
  $('#bTools').style.width = Math.min(100, tools/60*100) + '%';
  $('#bTurns').style.width = Math.min(100, turns/30*100) + '%';
  $('#bTok').style.width = Math.min(100, tokens/400000*100) + '%';
}

let running = false, toolCount = 0, turnCount = 0, startedAt = 0;
const renderedTraces = new Set();
let lastSendAt = 0;

let SID = localStorage.getItem('triage-session');
if (!SID){ SID = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())); localStorage.setItem('triage-session', SID); }

function renderHistory(items){
  inner.querySelectorAll('.msg').forEach(n => n.remove());
  if (!items.length) return;
  for (const m of items){
    if (m.role === 'user'){ addUser(m.text); continue; }
    const el = document.createElement('div');
    el.className = 'msg';
    el.innerHTML = `<div class="av">AI</div><div class="bubble"><div class="who">分诊 agent${m.at ? ' · ' + new Date(m.at).toLocaleTimeString('zh-CN',{hour12:false}) : ''}</div><div class="md"></div></div>`;
    el.querySelector('.md').innerHTML = md(m.text);
    inner.appendChild(el);
  }
  chat.scrollTop = chat.scrollHeight;
}

async function loadHistory(){
  try{
    const j = await (await fetch('/api/history?session=' + encodeURIComponent(SID))).json();
    if (j.items && j.items.length){ renderHistory(j.items); }
  }catch(e){}
}

$('#newSession').onclick = async () => {
  SID = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
  localStorage.setItem('triage-session', SID);
  await fetch('/api/history/reset', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({sessionId: SID})});
  inner.innerHTML = '';
  chat.scrollTop = 0;
};
async function send(){
  if (running) return;
  if (Date.now() - lastSendAt < 500) return;
  const task = input.value.trim();
  if (!task) return;
  lastSendAt = Date.now();
  running = true; $('#send').disabled = true;
  input.value = ''; input.style.height = 'auto';
  addUser(task);

  // 一次提问 = 一条 AI 消息；消息内部按时间顺序放 item（文字 / 工具 / 审批）
  const conv = addMessage();
  let curText = null;          // 当前正在写的文字 item
  let buf = '';
  let lastRender = 0;
  const toolMap = new Map();
  const toolStart = new Map();
  group = null; groupCount = 0;
  stick = true;
  toolCount = 0; turnCount = 0; startedAt = Date.now(); resetMeters();
  const timer = setInterval(() => setMeters({tools: toolCount, turns: turnCount, tokens: Number($('#mTok').textContent) || 0, ms: Date.now() - startedAt}), 500);

  const thinking = textItem();
  thinking.classList.add('thinking-holder');
  thinking.innerHTML = '<span class="thinking-txt">正在分析</span>';

  try{
    const res = await fetch('/api/triage', {method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({ task, mode: $('#mode').value, sessionId: SID })});
    if (!res.ok){ thinking.textContent = '启动失败：' + res.status; return; }

    const reader = res.body.getReader(); const dec = new TextDecoder(); let raw = '';
    while (true){
      const {value, done} = await reader.read(); if (done) break;
      raw += dec.decode(value, {stream:true});
      const parts = raw.split('\n\n'); raw = parts.pop();
      for (const part of parts){
        const line = part.split('\n').find(l => l.startsWith('data: '));
        if (!line) continue;
        const ev = JSON.parse(line.slice(6));

        if (ev.type === 'delta'){
          if (!curText){
            curText = thinking.classList.contains('thinking-holder') ? thinking : textItem();
            curText.classList.remove('thinking-holder');
            curText.innerHTML = '';
            buf = '';
          }
          buf += ev.text;
          const nowMs = Date.now();
          if (nowMs - lastRender > 90){
            lastRender = nowMs;
            curText.innerHTML = md(buf);
            maybeScroll();
          }
        }
        else if (ev.type === 'tool_start'){
          if (curText){ curText = null; buf = ''; }      // 文字段结束，工具段开始
          toolCount = ev.seq;
          setMeters({tools: toolCount, turns: turnCount, tokens: 0, ms: Date.now() - startedAt});
          toolStart.set(ev.seq, Date.now());
          toolMap.set(ev.seq, addTool({tool: ev.tool, args: ev.args, risk: ev.tool === 'ticket_create' ? 'write' : 'read'}));
        }
        else if (ev.type === 'tool_end'){
          const row = toolMap.get(ev.seq);
          if (row){
            const ms = Date.now() - (toolStart.get(ev.seq) ?? Date.now());
            row.classList.add('done');
            if (ev.isError) row.classList.add('err');
            row.querySelector('.st').textContent = (ev.isError ? '拦截' : '完成') + ' · ' + (ms >= 1000 ? (ms/1000).toFixed(1) + 's' : ms + 'ms');
            row.querySelector('.detail').textContent = ev.text || '';
          }
        }
        else if (ev.type === 'approval_created') addApprovalCard(ev.id, ev.summary, ev.hash);
        else if (ev.type === 'error') { if (!curText){ curText = textItem(); buf=''; } buf += `\n出错了：${ev.message}`; curText.innerHTML = md(buf); }
        else if (ev.type === 'done'){
          if (renderedTraces.has(ev.traceId)) continue;
          renderedTraces.add(ev.traceId);

          const finalText = (ev.final || buf || '').trim();
          window.lastFinal = finalText;
          window.lastTrace = ev.traceId;

          // 结论写进最后一个文字 item（没有就新建），不新增消息
          if (thinking.parentNode && thinking.classList.contains('thinking-holder')) thinking.remove();
          if (!curText) curText = textItem();
          curText.innerHTML = finalText ? md(finalText) : '（没有返回内容）';

          turnCount = ev.snapshot.turns;
          setMeters({tools: ev.snapshot.toolCalls, turns: turnCount, tokens: ev.snapshot.tokens, ms: ev.snapshot.durationMs});
          addMeta(ev.snapshot);
          if (group){
            const ms = ev.snapshot.durationMs ?? 0;
            group.dataset.done = '1';
            group.querySelector('.ght').innerHTML = `已处理 <b>${groupCount}</b> 次工具调用 · ${(ms/1000).toFixed(1)}s`;
            if (!group.dataset.userOpen) group.classList.add('collapsed');
            const st = group.querySelector('.gh .st'); if (st) st.textContent = '';
          }
          loadRuns(); loadApprovals();
        }
      }
    }
  }catch(e){
    if (!curText) curText = textItem();
    curText.innerHTML = md('异常：' + e.message);
  }
  finally{
    running = false; $('#send').disabled = false; clearInterval(timer);
    health();
  }
}

$('#send').onclick = send;
input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); send(); } });

// 审批
async function loadApprovals(){
  const j = await (await fetch('/api/approvals')).json();
  const pending = j.items.filter(a => a.status === 'pending');
  $('#navApv').textContent = pending.length || '';
  $('#navApv2').textContent = pending.length || '';
  $('#apvHint').textContent = j.items.length ? `${j.items.length} 张` : '';
  const cnt = { pending: 0, consumed: 0, expired: 0, denied: 0 };
  j.items.forEach(a => { if (cnt[a.status] !== undefined) cnt[a.status] += 1; });
  $('#apvKpi').innerHTML = `<div><b>${cnt.pending}</b><span>待处理</span></div>
    <div><b>${cnt.consumed}</b><span>已执行</span></div>
    <div><b>${cnt.expired}</b><span>已过期</span></div>
    <div><b>${cnt.denied}</b><span>已拒绝</span></div>`;

  // 右栏
  const rail = $('#railApv');
  rail.innerHTML = pending.length ? '' : '<div class="it"><span class="hint">暂无</span></div>';
  pending.slice(0, 2).forEach(a => {
    const d = document.createElement('div');
    d.className = 'it';
    d.innerHTML = `<b>${a.id}</b><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.summary).slice(0, 18)}</span>`;
    rail.appendChild(d);
  });

  const body = $('#apvBody'); body.innerHTML = '';
  $('#apvEmpty').style.display = j.items.length ? 'none' : 'block';
  for (const a of j.items){
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="mono">${a.id}</td><td class="apv-sum" title="${esc(a.summary || a.toolName)}">${esc(a.summary || a.toolName)}</td>
      <td><span class="chip ${a.risk === 'write' ? 'write' : ''}">${esc(a.risk)}</span></td>
      <td><span class="chip ${a.status === 'consumed' ? 'ok' : (a.status === 'pending' ? 'write' : 'err')}">${a.status}</span></td>
      <td class="mono">${new Date(a.expiresAt).toLocaleTimeString('zh-CN',{hour12:false})}</td><td></td>`;
    const td = tr.lastElementChild;
    if (a.status === 'pending' && ME && !ME.canApprove){
      td.innerHTML = `<span class="hint">需要审批人角色</span>`;
    } else if (a.status === 'pending'){
      const ok = document.createElement('button'); ok.className = 'ok'; ok.textContent = '批准';
      ok.onclick = async () => {
        ok.disabled = true;
        const j2 = await (await fetch(`/api/approvals/${a.id}/approve`, {method:'POST'})).json();
        $('#apvResult').textContent = j2.ok ? `✓ ${a.id} 已执行：${JSON.stringify(j2.result)}` : `✗ ${j2.code}：${j2.message}`;
        loadApprovals(); loadTickets();
      };
      const no = document.createElement('button'); no.className = 'no'; no.textContent = '拒绝';
      no.onclick = async () => { await fetch(`/api/approvals/${a.id}/deny`, {method:'POST'}); $('#apvResult').textContent = `已拒绝 ${a.id}`; loadApprovals(); };
      td.append(ok, document.createTextNode(' '), no);
    } else td.innerHTML = `<span class="hint">${a.status === 'consumed' ? '已执行' : a.status}</span>`;
    body.appendChild(tr);
  }
}

async function loadTickets(){
  const j = await (await fetch('/api/tickets')).json();
  const box = $('#ticketList'); box.innerHTML = '';
  if (!j.items.length){ box.innerHTML = '<div class="empty">还没有工单。</div>'; return; }
  const head = document.createElement('div');
  head.className = 'hint';
  head.style.marginBottom = '10px';
  head.textContent = `共 ${j.items.length} 张`;
  box.appendChild(head);

  for (const x of j.items){
    const d = document.createElement('div');
    d.className = 'ticket';
    const sevCls = x.severity === 'P0' ? 'err' : (x.severity === 'P1' ? 'write' : '');
    const trace = x.source_trace ? `<span class="hint">· ${esc(x.source_trace)}</span>` : '';
    d.innerHTML = `<div class="top">
        <span class="mono" style="color:var(--indigo)">${esc(x.ticket_id)}</span>
        <span class="chip ${sevCls}">${esc(x.severity)}</span>
        <span class="hint">${new Date(x.created_at).toLocaleString('zh-CN',{hour12:false})}</span>${trace}
        <button class="ghost" style="margin-left:auto; padding:2px 8px; font-size:11.5px">展开</button>
      </div>
      <div style="font-weight:600; margin-bottom:5px">${esc(x.title)}</div>
      <div class="detail">${esc(x.detail)}</div>`;
    const btn = d.querySelector('button');
    const det = d.querySelector('.detail');
    btn.onclick = () => {
      det.classList.toggle('open');
      btn.textContent = det.classList.contains('open') ? '收起' : '展开';
    };
    box.appendChild(d);
  }
}

async function loadRuns(){
  const j = await (await fetch('/api/runs')).json();
  const body = $('#runBody'); body.innerHTML = '';
  $('#runEmpty').style.display = j.items.length ? 'none' : 'block';
  let tok = 0, cost = 0, tools = 0;
  j.items.forEach(x => { tok += x.tokens||0; cost += x.costUsd||0; tools += x.toolCalls||0; });
  $('#kpi').innerHTML = `<div><b>${j.items.length}</b><span>run</span></div><div><b>${tok}</b><span>tokens</span></div>
    <div><b>$${(cost||0).toFixed(4)}</b><span>花费</span></div><div><b>${tools}</b><span>工具</span></div>`;

  const rail = $('#railRuns');
  rail.innerHTML = j.items.length ? '' : '<div class="it"><span class="hint">暂无记录</span></div>';
  j.items.slice(0, 4).forEach(x => {
    const d = document.createElement('div');
    d.className = 'it';
    d.innerHTML = `<b>${x.stop === 'COMPLETED' ? '✓' : x.stop === 'AWAITING_APPROVAL' ? '⏳' : '!'}</b>
      <span>${x.turns} 轮 · ${x.toolCalls} 工具</span><span class="sp">${(x.durationMs/1000).toFixed(1)}s</span>`;
    rail.appendChild(d);
  });

  for (const x of j.items){
    const tr = document.createElement('tr');
    const cls = x.stop === 'COMPLETED' ? 'ok' : (x.stop === 'AWAITING_APPROVAL' ? 'write' : 'err');
    tr.innerHTML = `<td class="mono">${new Date(x.at).toLocaleString('zh-CN',{hour12:false})}</td>
      <td><span class="chip ${cls}">${esc(x.stop)}</span></td><td>${x.turns}</td><td>${x.toolCalls}</td>
      <td>${x.tokens}</td><td>$${(x.costUsd||0).toFixed(4)}</td><td>${((x.durationMs||0)/1000).toFixed(1)}s</td>`;
    body.appendChild(tr);
  }
}

boot();

const qs = new URLSearchParams(location.search);
if (qs.get('tab')){ const b = document.querySelector(`.navv button[data-page="${qs.get('tab')}"]`); if (b) b.click(); }
if (qs.get('q')){ input.value = qs.get('q'); }
if (qs.get('auto') === '1') setTimeout(() => { if (ME) send(); }, 600);
