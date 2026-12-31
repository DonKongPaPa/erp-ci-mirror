#!/usr/bin/env node
/**
 * R-156：把 unit 档要跑的测试文件按固定片数切分，供 gate.sh 串行分片跑。
 *
 * 文件清单来自 `vitest list --filesOnly --json`（vitest 自己的发现结果），
 * 这里只做划分：每个文件恰好进一片，不重不漏，不拆文件，不做任何测试选择或过滤。
 * 按文件字节数从大到小贪心分到当前总字节最小的片，尽量把重的测试均匀摊开；
 * 同样输入每次得到同样的分片（确定性）。
 *
 * 用法：
 *   node scripts/ci/shard-unit-tests.mjs --list <vitest-list.json> --shards <N> \
 *     --app <app-local 路径> --out <plan.json>
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function usage(message) {
  if (message) console.error(`[shard-unit-tests] ${message}`);
  console.error(
    '用法：shard-unit-tests.mjs --list <vitest-list.json> --shards <N> --app <app-local 路径> --out <plan.json>',
  );
  process.exit(2);
}

function parseArgs(argv) {
  const options = { list: null, shards: null, app: null, out: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--list') options.list = argv[++index];
    else if (arg === '--shards') options.shards = argv[++index];
    else if (arg === '--app') options.app = argv[++index];
    else if (arg === '--out') options.out = argv[++index];
    else usage(`未知参数：${arg}`);
  }
  for (const value of [options.list, options.shards, options.app, options.out]) {
    if (value === undefined || value === '') usage('参数缺少取值');
  }
  options.app = path.resolve(options.app);
  const shards = Number(options.shards);
  if (!Number.isInteger(shards) || shards < 1) {
    usage(`--shards 必须是正整数，收到：${options.shards}`);
  }
  options.shards = shards;
  return options;
}

function readListedFiles(file, appDir) {
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    usage(`读不了 vitest 文件清单 ${file}：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(data)) usage(`vitest 文件清单不是数组：${file}`);
  const files = [];
  const seen = new Set();
  for (const item of data) {
    const raw = typeof item === 'string' ? item : item?.file;
    if (typeof raw !== 'string' || raw.length === 0) {
      usage(`清单里有读不出路径的条目：${JSON.stringify(item)}`);
    }
    const absolute = path.resolve(raw);
    const relative = path.relative(appDir, absolute).split(path.sep).join('/');
    if (relative === '' || relative.startsWith('../') || path.isAbsolute(relative)) {
      usage(`测试文件不在 app-local 目录下：${raw}`);
    }
    if (seen.has(relative)) continue;
    seen.add(relative);
    files.push({ relative, absolute });
  }
  return files;
}

const options = parseArgs(process.argv.slice(2));
const entries = readListedFiles(options.list, options.app);

if (entries.length === 0) {
  writeFileSync(
    options.out,
    `${JSON.stringify({ totalFiles: 0, shardCount: 0, shards: [] }, null, 2)}\n`,
  );
  process.exit(0);
}

const shardCount = Math.min(options.shards, entries.length);
const sized = entries.map((entry) => ({
  ...entry,
  bytes: existsSync(entry.absolute) ? statSync(entry.absolute).size : 0,
}));
sized.sort((left, right) =>
  right.bytes !== left.bytes
    ? right.bytes - left.bytes
    : left.relative.localeCompare(right.relative),
);

const buckets = Array.from({ length: shardCount }, () => ({ bytes: 0, files: [] }));
for (const entry of sized) {
  let target = 0;
  for (let index = 1; index < buckets.length; index += 1) {
    if (buckets[index].bytes < buckets[target].bytes) target = index;
  }
  buckets[target].bytes += entry.bytes;
  buckets[target].files.push(entry.relative);
}

const shards = buckets.map((bucket, index) => {
  const files = [...bucket.files].sort();
  return { index: index + 1, fileCount: files.length, bytes: bucket.bytes, files };
});
writeFileSync(
  options.out,
  `${JSON.stringify(
    { totalFiles: entries.length, shardCount, shards },
    null,
    2,
  )}\n`,
);
