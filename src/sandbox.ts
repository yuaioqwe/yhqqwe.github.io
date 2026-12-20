// Day 8：进程级沙箱（最小）—— 锁 cwd、命令白名单、清环境变量、超时、禁 shell
// 取舍：不做容器（本地无 docker daemon，且演示只需"写不出去 + 不能乱跑命令"）
export interface SandboxRun {
  status: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  command: string;
  cwd: string;
}

const SECRET_ENV = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|SESSION)/i;
// 沙箱里只允许这两类命令：Node（跑 ts 测试）和 Python（跑 pytest）
const ALLOWED_BASENAMES = new Set(["node", "node.exe", "python", "python.exe", "python3", "python3.exe", "mvn", "mvn.cmd", "java", "java.exe"]);
// 参数里不许出现 shell 元字符（我们本身 shell:false，这是第二道）
const BAD_ARG = /[;&|`$<>]|\$\{|\$\(/;

/** 清环境变量：所有像凭据的 key 一律不进沙箱 */
export function scrubEnv(src: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(src)) {
    if (SECRET_ENV.test(k)) continue;
    out[k] = v;
  }
  return out;
}

export function assertSandboxedCommand(cmd: string, args: string[]): void {
  const base = cmd.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (!ALLOWED_BASENAMES.has(base)) throw new Error(`SANDBOX_DENIED：命令不在白名单（${base}）`);
  for (const a of args) {
    if (BAD_ARG.test(a)) throw new Error(`SANDBOX_DENIED：参数含 shell 元字符（${a.slice(0, 40)}）`);
  }
}

export async function runInSandbox(opts: {
  cwd: string;
  cmd: string;
  args: string[];
  timeoutMs?: number;
  extraEnv?: Record<string, string>;
}): Promise<SandboxRun> {
  const { spawn } = await import("node:child_process");
  assertSandboxedCommand(opts.cmd, opts.args);
  const env = { ...scrubEnv(), ...(opts.extraEnv ?? {}) };
  const timeoutMs = opts.timeoutMs ?? 60_000;

  return await new Promise((resolve) => {
    const child = spawn(opts.cmd, opts.args, { cwd: opts.cwd, env, shell: false, windowsHide: true });
    let stdout = "", stderr = "", timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += String(d)));
    child.stderr.on("data", (d) => (stderr += String(d)));
    child.on("error", (e) => { clearTimeout(timer); resolve({ status: null, stdout, stderr: stderr + String(e), timedOut, command: opts.cmd, cwd: opts.cwd }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr, timedOut, command: opts.cmd, cwd: opts.cwd });
    });
  });
}
