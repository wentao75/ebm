// pipeline-exit.test.js —— 下载脚本非零退出时 runPipeline 必须报 ok=false
//
// 回归：2026-12-17 18:17 下载脚本因 ssl.SSLEOFError 崩溃（exit 1），
// runPipeline 当时仍然返回 ok:true，界面照样显示「完成」。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("fs/promises");
const os = require("os");
const path = require("path");

const TMP = path.join(os.tmpdir(), `ebm-pipeline-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const WATCH = path.join(TMP, "watch");
process.env.EBM_DATA_DIR = path.join(TMP, "data");
process.env.EBM_WATCH_DIR = WATCH;

const { runPipeline } = require("../dist/pipeline.js");

async function writeStubs({ downloadExit = 0, downloadMsg = "stub download" } = {}) {
  await fsp.mkdir(WATCH, { recursive: true });
  await fsp.writeFile(
    path.join(WATCH, "download_books.py"),
    `import sys\nprint(${JSON.stringify(downloadMsg)})\nsys.exit(${downloadExit})\n`,
    "utf-8",
  );
  await fsp.writeFile(path.join(WATCH, "move_to_icloud.py"), "print('stub move done')\n", "utf-8");
}

test("下载脚本非零退出 → runPipeline.ok=false（不再报「完成」）", async () => {
  await writeStubs({ downloadExit: 3, downloadMsg: "boom" });
  const chunks = [];
  const r = await runPipeline([24198], (s) => chunks.push(s));
  assert.equal(r.ok, false, "exit 3 必须判失败");
  assert.match(r.log, /\[exit 3\] download_books\.py/);
  assert.match(r.log, /boom/);
  // 仍然要跑归档脚本：已下载成功的部分不能丢
  assert.match(r.log, /move_to_icloud\.py/);
});

test("下载脚本正常退出 → ok=true", async () => {
  await writeStubs({ downloadExit: 0, downloadMsg: "ok" });
  const r = await runPipeline([24198], () => {});
  assert.equal(r.ok, true);
});

test("失败后任务锁已释放（可立即重试）", async () => {
  await writeStubs({ downloadExit: 2 });
  const r1 = await runPipeline([24198], () => {});
  assert.equal(r1.ok, false);
  const r2 = await runPipeline([24198], () => {});
  assert.equal(r2.ok, false);
  assert.doesNotMatch(r2.log, /已有任务在执行中/, "锁必须已释放");
});
