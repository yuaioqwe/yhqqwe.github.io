// Day 8：改代码的隔离与门禁
// 隔离：改在 data/workspaces/<id>/ 的副本里，主仓不动
// 门禁：改完在副本里跑仓库自带测试，不过就不交付
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

import { repoRevision } from "./tools/code-search.js";
import { runInSandbox } from "./sandbox.js";
import { applyHunks, parsePatch, summarizeChange, type PatchOp } from "./patch.js";

export const WORKSPACE_ROOT = process.env.TRIAGE_WORKSPACE_ROOT ?? path.resolve("data/workspaces");

/** 路径必须在仓库副本内（挡 ../ 与绝对路径） */
export function resolveInside(root: string, p: string): string {
  const full = path.resolve(root, p);
  const rel = path.relative(root, full);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`PATH_ESCAPE：${p} 不在仓库内`);
  }
  return full;
}

export interface WorkspaceInfo {
  id: string;
  dir: string;
  baseline: string; // 基线 revision（内容哈希 / commit）
  source: string;
}

export async function createWorkspace(id: string, sourceRepo: string): Promise<WorkspaceInfo> {
  const dir = path.join(WORKSPACE_ROOT, id);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await cp(sourceRepo, dir, { recursive: true });
  const baseline = await repoRevision(sourceRepo);
  return { id, dir, baseline, source: sourceRepo };
}

export interface PatchResult {
  ok: boolean;
  files: Array<{ path: string; removed: string[]; added: string[] }>;
  diffHash: string;
  workspaceDir: string;
}

/** 在隔离副本里应用 patch；不碰主仓 */
export async function applyPatchInWorkspace(ws: WorkspaceInfo, patchText: string): Promise<PatchResult> {
  const ops: PatchOp[] = parsePatch(patchText);
  const files: PatchResult["files"] = [];

  for (const op of ops) {
    const target = resolveInside(ws.dir, op.path);
    if (!existsSync(target)) throw new Error(`FILE_NOT_FOUND：${op.path}`);
    const before = await readFile(target, "utf-8");
    const { content: after } = applyHunks(before, op.hunks);
    const { removed, added } = summarizeChange(before, after);
    await writeFile(target, after, "utf-8");
    files.push({ path: op.path, removed, added });
  }

  const diffText = files
    .map((f) => `--- a/${f.path}\n+++ b/${f.path}\n` + f.removed.map((l) => `-${l}`).join("\n") + "\n" + f.added.map((l) => `+${l}`).join("\n"))
    .join("\n");
  const diffHash = createHash("sha256").update(diffText).digest("hex").slice(0, 16);
  return { ok: true, files, diffHash, workspaceDir: ws.dir };
}

export interface GateResult {
  ok: boolean;
  compileOk?: boolean;
  compileOutput?: string;
  kind: "node" | "pytest" | "maven" | "none";
  testFiles: string[];
  passed: number;
  failed: number;
  output: string;
  sandbox?: { command: string; cwd: string; timedOut: boolean };
}

export interface GateOptions {
  kind?: "node" | "pytest" | "maven";
  javaHome?: string;    // maven 用：默认读 TRIAGE_JAVA_HOME
  mavenHome?: string;   // Maven 安装目录；默认读 TRIAGE_MAVEN_HOME
  args?: string[];      // pytest 附加参数（如 -k "unquote_unreserved"）
  python?: string;      // 默认读 TRIAGE_PYTHON 或 python
}

/** 测试门禁：命令固定、跑在沙箱里（cwd 锁在副本 / 只允许 node|python / 清凭据环境变量 / 超时） */
export async function runGate(ws: WorkspaceInfo, opts: GateOptions = {}): Promise<GateResult> {
  const testsDir = path.join(ws.dir, "tests");
  const hasTestsDir = existsSync(testsDir);
  const entries = hasTestsDir ? await readdir(testsDir) : [];
  const tsFiles = entries.filter((f) => f.endsWith(".test.ts")).map((f) => path.join(testsDir, f));
  const pyFiles = entries.filter((f) => /^test_.*\.py$/.test(f)).map((f) => path.join(testsDir, f));

  const hasPom = existsSync(path.join(ws.dir, "pom.xml"));
  const kind: "node" | "pytest" | "maven" | "none" = opts.kind ?? (hasPom ? "maven" : tsFiles.length ? "node" : pyFiles.length ? "pytest" : "none");
  if (kind === "none" && !hasTestsDir) return { ok: false, kind: "none", testFiles: [], passed: 0, failed: 0, output: "GATE_NO_TESTS：仓库里没有 tests 目录" };
  if (kind === "maven") {
    // mvn.cmd 需要 shell（sandbox 禁 shell），所以直接用 java + plexus classworlds 启动 Maven
    const javaHome = opts.javaHome ?? process.env.TRIAGE_JAVA_HOME ?? process.env.JAVA_HOME ?? "";
    const mavenHome = opts.mavenHome ?? process.env.TRIAGE_MAVEN_HOME ?? "";
    const javaExe = javaHome ? path.join(javaHome, "bin", process.platform === "win32" ? "java.exe" : "java") : "java";
    if (!mavenHome) {
      return { ok: false, kind: "maven", testFiles: [], passed: 0, failed: 0, output: "GATE_NO_MAVEN：没配 TRIAGE_MAVEN_HOME / mavenHome，无法跑 mvn 编译" };
    }
    const bootDir = path.join(mavenHome, "boot");
    const cwJar = existsSync(bootDir) ? (await readdir(bootDir)).find((f) => /^plexus-classworlds-.*\.jar$/.test(f)) : undefined;
    if (!cwJar) return { ok: false, kind: "maven", testFiles: [], passed: 0, failed: 0, output: `GATE_NO_MAVEN：${bootDir} 下找不到 plexus-classworlds jar` };
    const args = [
      "-classpath", path.join(bootDir, cwJar),
      `-Dclassworlds.conf=${path.join(mavenHome, "bin", "m2.conf")}`,
      `-Dmaven.home=${mavenHome}`,
      `-Dmaven.multiModuleProjectDirectory=${ws.dir}`,
      "org.codehaus.plexus.classworlds.launcher.Launcher",
      "-B", "-DskipTests", "compile",
    ];
    const r = await runInSandbox({ cwd: ws.dir, cmd: javaExe, args, timeoutMs: 240_000, extraEnv: { JAVA_HOME: javaHome || undefined as unknown as string } });
    const output = (r.stdout + r.stderr).trim();
    const ok = r.status === 0 && /BUILD SUCCESS/i.test(output);
    return {
      ok, compileOk: ok, compileOutput: output.split("\n").slice(-6).join("\n"), kind: "maven",
      testFiles: [], passed: 0, failed: 0, output: output.split("\n").slice(-10).join("\n"),
      sandbox: { command: "java … plexus.classworlds.launcher -B -DskipTests compile", cwd: ws.dir, timedOut: r.timedOut },
    };
  }

  if (kind === "node") {
    // 先编译/类型检查（有 tsconfig 就 tsc --noEmit）
    let compileOk: boolean | undefined;
    let compileOutput = "";
    if (existsSync(path.join(ws.dir, "tsconfig.json"))) {
      const tsc = path.resolve("node_modules/typescript/bin/tsc");
      const c = await runInSandbox({ cwd: ws.dir, cmd: process.execPath, args: [tsc, "-p", path.join(ws.dir, "tsconfig.json"), "--noEmit"], timeoutMs: 90_000 });
      compileOk = c.status === 0;
      compileOutput = (c.stdout + c.stderr).trim().split("\n").slice(-6).join("\n");
    }
    const r = await runInSandbox({ cwd: process.cwd(), cmd: process.execPath, args: ["--import", "tsx", "--test", ...tsFiles], timeoutMs: 60_000 });
    const output = (r.stdout + r.stderr).trim();
    const passed = Number(/(?:#|ℹ) pass (\d+)/.exec(output)?.[1] ?? 0);
    const failed = Number(/(?:#|ℹ) fail (\d+)/.exec(output)?.[1] ?? 0);
    return {
      ok: (compileOk !== false) && r.status === 0 && failed === 0 && !r.timedOut, compileOk, compileOutput, kind, testFiles: tsFiles.map((f) => path.relative(ws.dir, f).replace(/\\/g, "/")),
      passed, failed, output: output.split("\n").slice(-12).join("\n"),
      sandbox: { command: "node --import tsx --test ...", cwd: process.cwd(), timedOut: r.timedOut },
    };
  }

  // pytest：cwd 锁在副本里，PYTHONPATH=src，只允许 python 解释器
  const python = opts.python ?? process.env.TRIAGE_PYTHON ?? "python";
  // 先编译（compileall）：语法错直接拦，不用等测试
  const c = await runInSandbox({ cwd: ws.dir, cmd: python, args: ["-m", "compileall", "-q", "."], timeoutMs: 90_000, extraEnv: { PYTHONDONTWRITEBYTECODE: "1" } });
  const compileOk = c.status === 0;
  const compileOutput = (c.stdout + c.stderr).trim().split("\n").slice(-6).join("\n");
  if (!compileOk) {
    return { ok: false, compileOk, compileOutput, kind, testFiles: pyFiles.map((f) => path.relative(ws.dir, f).replace(/\\/g, "/")).slice(0, 8), passed: 0, failed: 0, output: `COMPILE_FAILED\n${compileOutput}` };
  }
  const args = ["-m", "pytest", "-q", "-p", "no:cacheprovider", ...(opts.args ?? ["tests"])];
  const r = await runInSandbox({ cwd: ws.dir, cmd: python, args, timeoutMs: 120_000, extraEnv: { PYTHONPATH: "src", PYTHONDONTWRITEBYTECODE: "1" } });
  const output = (r.stdout + r.stderr).trim();
  const passed = Number(/(\d+) passed/.exec(output)?.[1] ?? 0);
  const failed = Number(/(\d+) failed/.exec(output)?.[1] ?? 0);
  const errors = Number(/(\d+) error/.exec(output)?.[1] ?? 0);
  return {
    ok: compileOk && r.status === 0 && failed === 0 && errors === 0 && !r.timedOut, compileOk, compileOutput, kind,
    testFiles: pyFiles.map((f) => path.relative(ws.dir, f).replace(/\\/g, "/")).slice(0, 8),
    passed, failed: failed + errors, output: output.split("\n").slice(-12).join("\n"),
    sandbox: { command: `${path.basename(python)} -m pytest ${args.slice(4).join(" ")}`, cwd: ws.dir, timedOut: r.timedOut },
  };
}
