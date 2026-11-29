#!/usr/bin/env node
// 把 vitest 的 JSON 报告按文件耗时排一遍，打出最慢的若干份、按目录的合计与最慢的用例。
// 欠账 D-095 的量具：单测线在 4 核 runner 上越来越慢，判据产物里原先只有判定结果，没法排序。
// 只读报告、只打印，不改任何文件；报告缺失或读不出来时打一行说明并以 0 退出 —— 它不是闸门。
// 各文件并行跑，耗时相加大于墙钟时间，只用来比大小。
// 用法：node scripts/ci/slowest-tests.mjs <vitest.json> [份数，默认 25] [用例数，默认 15]
import { readFileSync } from "node:fs";

const [report, filesArg, casesArg] = process.argv.slice(2);
const fileLimit = Math.max(1, Number(filesArg) || 25);
const caseLimit = Math.max(1, Number(casesArg) || 15);
if (!report) {
  console.error("用法：slowest-tests.mjs <vitest.json> [份数] [用例数]");
  process.exit(2);
}

let data;
try {
  data = JSON.parse(readFileSync(report, "utf8"));
} catch (error) {
  console.log(`[slowest] 读不到报告 ${report}：${error.message}`);
  process.exit(0);
}

const seconds = (ms) => (ms / 1000).toFixed(1);
// 路径只留 tests/ 之后的一段：报告里是 runner 上的绝对路径。
const short = (name) => {
  const at = name.lastIndexOf("/tests/");
  return at === -1 ? name : name.slice(at + 1);
};

const files = [];
const cases = [];
for (const item of Array.isArray(data.testResults) ? data.testResults : []) {
  const assertions = Array.isArray(item.assertionResults)
    ? item.assertionResults
    : [];
  // 没跑完的文件没有 endTime，不计入耗时，免得把 0 秒当成最快。
  if (Number.isFinite(item.startTime) && Number.isFinite(item.endTime)) {
    files.push({
      name: short(String(item.name)),
      ms: item.endTime - item.startTime,
      tests: assertions.length,
    });
  }
  for (const assertion of assertions) {
    if (Number.isFinite(assertion.duration)) {
      cases.push({
        name: short(String(item.name)),
        full: String(assertion.fullName ?? assertion.title ?? ""),
        ms: assertion.duration,
      });
    }
  }
}
files.sort((a, b) => b.ms - a.ms);
cases.sort((a, b) => b.ms - a.ms);

const byDir = new Map();
for (const file of files) {
  const dir = file.name.match(/^tests\/([^/]+)\//u)?.[1] ?? "其它";
  const entry = byDir.get(dir) ?? { ms: 0, count: 0 };
  entry.ms += file.ms;
  entry.count += 1;
  byDir.set(dir, entry);
}
const dirs = [...byDir].sort((a, b) => b[1].ms - a[1].ms);
const total = files.reduce((sum, file) => sum + file.ms, 0);

console.log(
  `[slowest] ${files.length} 个文件，各文件耗时相加 ${seconds(total)} 秒（并行跑，大于墙钟时间）`,
);
console.log(
  `[slowest] 按目录：${dirs
    .map(
      ([dir, entry]) =>
        `${dir} ${seconds(entry.ms)} 秒（${entry.count} 个文件）`,
    )
    .join(" | ")}`,
);
console.log(`[slowest] 最慢的 ${Math.min(fileLimit, files.length)} 份：`);
files
  .slice(0, fileLimit)
  .forEach((file, index) =>
    console.log(
      `  ${index + 1}. ${seconds(file.ms)} 秒  ${file.tests} 条  ${file.name}`,
    ),
  );
console.log(`[slowest] 最慢的 ${Math.min(caseLimit, cases.length)} 条用例：`);
cases
  .slice(0, caseLimit)
  .forEach((item, index) =>
    console.log(
      `  ${index + 1}. ${seconds(item.ms)} 秒  ${item.full}  (${item.name})`,
    ),
  );
