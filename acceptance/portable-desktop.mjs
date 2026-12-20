import { spawnSync } from "node:child_process";

export const hostCases = {
  validate: "[requires-orca] 插件校验通过：trusted-worker、仅 workspace:read、三条命令、状态栏、零默认快捷键",
  instructions: "[requires-orca] 安装与卸载指引：只调用只读命令，命令文本经 PowerShell 解析无错误",
  approval: "[requires-orca] 授权请求与内容变化：宿主随内容签发新指纹，setup 不用文件哈希拼授权指令",
  packagePlugin: "[requires-orca] 本机 Orca 校验包内插件通过",
  packageSetup: "[requires-orca] setup orca 经包内 wayfinder.cmd 只读输出包内插件目录；宿主不可用 → 1",
};

if (import.meta.main) {
  const names = Object.values(hostCases);
  if (new Set(names).size !== 5 || names.length !== 5) throw new Error("Expected exactly five Orca cases");
  const pattern = names.map(RegExp.escape).join("|");
  const result = spawnSync(process.execPath, [
    "--test", "--test-concurrency=1", `--test-skip-pattern=^(?:${pattern})$`, "acceptance/desktop-open-*.test.mjs",
  ], { stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
