
const el = {innerHTML:'', };
const gs = [];
globalThis.document = {
  querySelector: (sel) => el,
  querySelectorAll: (sel) => ({ forEach: (fn)=>{} }),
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


console.log('detail len', el.innerHTML.length); console.log(el.innerHTML.slice(0,120));