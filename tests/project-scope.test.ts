import { describe, expect, it } from "vitest";
import { resolveProjectScope } from "../src/projects.js";

describe("项目作用域", () => {
  it("显式选中的书店项目优先于任务文字里的生鲜关键词", () => {
    expect(resolveProjectScope("ebookstore", "客户说生鲜订单的选地址页异常").id).toBe("ebookstore");
  });
  it("没有显式选择时按任务识别项目", () => {
    expect(resolveProjectScope(undefined, "生鲜订单金额不对").id).toBe("daily-fresh");
    expect(resolveProjectScope("", "EBookStore 结算金额不对").id).toBe("ebookstore");
  });
  it("没有显式选择和关键词时沿用既有会话项目", () => {
    expect(resolveProjectScope(undefined, "继续查这个问题", "ebookstore").id).toBe("ebookstore");
  });
  it("新会话无显式选择且无关键词时沿用上一条提问可识别的项目", () => {
    expect(resolveProjectScope(undefined, "把刚才查到的列出来", undefined, "在书店里核对结算金额").id).toBe("ebookstore");
  });
  it("无效的显式项目不阻止回退", () => {
    expect(resolveProjectScope("unknown", "书店支付页面报错").id).toBe("ebookstore");
    expect(resolveProjectScope("unknown", "继续查").id).toBe("daily-fresh");
  });
});
