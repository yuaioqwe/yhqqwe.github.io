// 目标项目作用域：把"查哪个项目的代码/库/知识"定下来，
// 避免 agent 去搜它自己（triage-agent）或 demo 仓库
export interface TargetProject {
  id: string;
  name: string;
  root: string;        // 代码仓库根（相对 triage-agent 工作目录）
  db?: string;         // 自带的 sqlite（有才给）
  keywords: string[];  // 从用户话里认项目
}

export const PROJECTS: TargetProject[] = [
  {
    id: "daily-fresh",
    name: "daily-fresh 生鲜购物网站",
    root: "fixtures/repos/daily-fresh",
    db: "fixtures/repos/daily-fresh/db.sqlite3",
    keywords: ["daily-fresh", "dailyfresh", "生鲜", "df_cart", "df_order", "df_goods", "df_user"],
  },
  {
    id: "ebookstore",
    name: "EBookStore 书店电商",
    root: "fixtures/repos/ebookstore",
    keywords: ["ebookstore", "ebook", "书店", "电子书", "basket", "checkout"],
  },
  {
    id: "food-app",
    name: "Django-Food-App 外卖点餐",
    root: "fixtures/repos/food-app",
    db: "fixtures/repos/food-app/db.sqlite3",
    keywords: ["food-app", "food app", "外卖", "点餐", "maek_order", "订餐"],
  },
  {
    id: "newbee-mall",
    name: "newbee-mall 新蜂商城",
    root: "fixtures/repos/newbee-mall",
    keywords: ["newbee", "新蜂", "saveOrder", "spring", "拼团", "商城"],
  },
  {
    id: "conduit",
    name: "Conduit 博客社区",
    root: "fixtures/repos/conduit",
    keywords: ["conduit", "博客", "文章", "评论", "关注"],
  },
];

export function resolveProject(text: string): TargetProject | undefined {
  const t = (text || "").toLowerCase();
  // 先按 id / 名称精确命中
  for (const p of PROJECTS) {
    if (t.includes(p.id.toLowerCase()) || t.includes(p.name.toLowerCase())) return p;
  }
  let best: { p: TargetProject; hits: number } | undefined;
  for (const p of PROJECTS) {
    const hits = p.keywords.filter((k) => t.includes(k.toLowerCase())).length;
    if (hits > 0 && (!best || hits > best.hits)) best = { p, hits };
  }
  return best?.p;
}

/** 项目作用域：显式选择优先，未指定时才依次从任务、既有会话和上一条提问推断。 */
export function resolveProjectScope(explicitProject: string | undefined, task: string, priorProject?: string, histText?: string): TargetProject {
  return resolveProject(explicitProject ?? "") ?? resolveProject(task) ?? resolveProject(priorProject ?? "") ?? resolveProject(histText ?? "") ?? PROJECTS[0];
}

export function projectListText(): string {
  return PROJECTS.map((p) => `- ${p.id}：${p.name}`).join("\n");
}
