// 只延长测试后端的进程退出阶段。监听端口已关闭，PID 尚存活。
if (process.argv.includes("--data-dir")) {
  process.on("exit", () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.EXIT_DELAY_MS)));
}
