#!/usr/bin/env node
/**
 * R-044 调度工作台：一条命令生成一个不入库的静态页面。
 *
 *   node scripts/dev/workbench.mjs            # 生成 .local/workbench/index.html，并打印路径
 *   node scripts/dev/workbench.mjs --open     # 生成之后用默认浏览器打开
 *
 * 只用 Node 内置模块。只读；不改仓库文件以外的任何状态；不调用模型；不联网（gh 除外，且取不到就标「取不到」）。
 * 任务书正文（metadata.json 的 prompt）绝不进页面：这里只按白名单取描述、状态、起止时间、用量、模型。
 *
 * 给测试用的开关（不是页面功能）：
 *   WORKBENCH_REPO_ROOT   把仓库根指到临时目录
 *   WORKBENCH_AGENTS_DIR  把运行记录目录指到临时目录
 *   WORKBENCH_GH_MODE=off 模拟 gh 不可用
 *   WORKBENCH_GH_STUB_DIR 用目录里的 pr.json / run.json 代替 gh 调用
 */

import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const POOL_RELATIVE = path.join('wiki', '项目决策', '需求', '需求池.md');
const FOLLOW_UP_RELATIVE = path.join('wiki', '项目决策', '需求', '需求跟进记录.md');
const FEEDBACK_RELATIVE = path.join('wiki', '项目决策', '流程与治理', '用户反馈台账.md');
const QUESTIONS_RELATIVE = path.join('HANDOFF', 'tasks', 'confirmations.json');
const STATE_RELATIVE = path.join('.local', 'confirmations', 'state.json');
const OUTPUT_RELATIVE = path.join('.local', 'workbench', 'index.html');
const DEFAULT_AGENTS_DIR = path.join('/home', 'ray', '.zcode', 'cli', 'agents');
const NO_ROOT_REASON = `找不到仓库根（缺 ${POOL_RELATIVE}）`;

const STATUSES = [
  '待评估',
  '可行性已确认',
  '需业务决策',
  '方案已定',
  '已排期',
  '实现中',
  '待验收',
  '已实现',
];
const RESOLVED_EXTERNALS = new Set(['X-01', 'X-02', 'X-08']);
const CLOSED_FEEDBACK = new Set(['已落地', '已修复', '已答复']);
const RECENT_FINISHED = 20;

// 由应用端点设置：应用内链接跟着这次访问的地址与前缀走；仓库文件链接在应用里点不通
// （应用不提供仓库文件），渲染成纯文本。单独跑脚本时两者都不设，行为照旧。
const APP_MODE = process.env.WORKBENCH_IN_APP === '1';
const APP_BASE = (process.env.WORKBENCH_APP_BASE ?? '')
  .trim()
  .replace(/\/+$/u, '');

// ---------- 基础工具 ----------

function findRepoRoot(start) {
  let current = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(current, POOL_RELATIVE))) return current;
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function repoRoot() {
  const override = process.env.WORKBENCH_REPO_ROOT;
  if (override) {
    // 测试开关也按仓库根的同一条判据认：指到不存在的目录时按「找不到仓库根」失败，
    // 不要拿着一份空数据生成一张看起来正常的页面。
    const candidate = path.resolve(override);
    return existsSync(path.join(candidate, POOL_RELATIVE)) ? candidate : undefined;
  }
  return (
    findRepoRoot(process.cwd()) ??
    findRepoRoot(path.resolve(import.meta.dirname, '../..'))
  );
}

/** 页面里所有外来文本都过这一道：脱敏 + 压空白，再交给 esc 做 HTML 转义。 */
function clean(value) {
  return String(value ?? '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/gu, '〔邮箱已隐去〕')
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/gu, '〔号码已隐去〕')
    .replace(/\b(?:sk|gh[pousr]|xox[baprs])-[A-Za-z0-9_-]{8,}\b/giu, '〔令牌已隐去〕')
    .replace(/示例/gu, '客户')
    .replace(/\s+/gu, ' ')
    .trim();
}

function esc(value) {
  return clean(value)
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');
}

/**
 * 可见文本：先按 esc 转义，再把成对的行内 **粗体** 与 `代码` 变成真实标签。
 * 原始素材里会有落单的标记（奇数个反引号、被截断切开的一对），页面上不留它们：
 * 成对的照旧渲染，剩下的反引号与 `**` 直接去掉。
 */
function inline(value) {
  return esc(value)
    .replace(/\*\*([^*]+)\*\*/gu, '<strong>$1</strong>')
    .replace(/`([^`]+)`/gu, '<code>$1</code>')
    .replace(/`/gu, '')
    .replace(/\*\*/gu, '');
}

async function readText(filePath) {
  try {
    return { ok: true, text: await readFile(filePath, 'utf8') };
  } catch (error) {
    return { ok: false, reason: error?.message ?? String(error) };
  }
}

async function readJson(filePath, fallback) {
  try {
    return { ok: true, data: JSON.parse(await readFile(filePath, 'utf8')) };
  } catch (error) {
    if (error?.code === 'ENOENT' && fallback !== undefined) {
      return { ok: true, data: fallback };
    }
    return { ok: false, reason: error?.message ?? String(error) };
  }
}

/** 从 HTML 所在位置回到仓库根的相对链接。 */
function link(relative) {
  return `../../${relative.split(path.sep).join('/')}`;
}

/** 指向仓库文件的链接：应用内模式渲染成「本机文件：路径」纯文本，本地运行照旧是 <a>。
 *  可见文字过 inline（出处字段有时是带行内标记的一句话）；href 属性不动。 */
function fileLink(relative, label) {
  const shown = relative.split(path.sep).join('/');
  if (APP_MODE) return `本机文件：${inline(shown)}`;
  return `<a href="${link(relative)}">${inline(label ?? shown)}</a>`;
}

/** 指向应用内页面的链接：带基地址时跟着它走；没给基地址时保持本机开发地址。 */
function appHref(pathname) {
  if (APP_BASE) return `${APP_BASE}${pathname}`;
  return `http://127.0.0.1:13000/main${pathname}`;
}

function cells(line) {
  return line.split('|').slice(1, -1).map((cell) => cell.trim());
}

function plainStatus(cell) {
  return String(cell ?? '').replace(/（[^）]*）/gu, '').trim();
}

function stripBackticks(value) {
  return String(value ?? '')
    .replace(/^`|`$/gu, '')
    .trim();
}

function stamp() {
  const date = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const zone = `${sign}${pad(Math.floor(Math.abs(offsetMinutes) / 60))}:${pad(Math.abs(offsetMinutes) % 60)}`;
  return (
    [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-') +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${zone}`
  );
}

function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  return `${minutes} 分 ${seconds % 60} 秒`;
}

function firstSentence(text, limit = 140) {
  const value = clean(text);
  const cut = value.search(/[。；]/u);
  const candidate = cut > 0 ? value.slice(0, cut + 1) : value;
  return candidate.length > limit ? `${candidate.slice(0, limit)}…` : candidate;
}

// ---------- 取数与解析 ----------

function parsePool(text) {
  const requirements = [];
  const externals = [];
  let inExternals = false;
  for (const line of text.split(/\r?\n/u)) {
    if (/^###\s+外部阻塞项/u.test(line)) {
      inExternals = true;
      continue;
    }
    if (/^#{2,3}\s/u.test(line)) inExternals = false;
    if (/^\|\s*R-\d{3}\s*\|/u.test(line)) {
      const column = cells(line);
      requirements.push({
        id: column[0],
        name: column[1],
        category: stripBackticks(column[2]),
        status: plainStatus(column[3]),
        weight: stripBackticks(column[4]),
        dependencies: column[5],
      });
    }
    if (inExternals && /^\|\s*X-\d{2,3}\s*\|/u.test(line)) {
      const column = cells(line);
      if (!column[2]?.includes('用户提供')) continue;
      const since = `${column[2]} ${column[3]}`.match(/20\d{2}-\d{2}-\d{2}/u)?.[0];
      externals.push({ id: column[0], item: column[1], blockedBy: column[2], since });
    }
  }
  return { requirements, externals };
}

function parseFollowUps(text) {
  const latest = new Map();
  let current;
  for (const line of text.split(/\r?\n/u)) {
    const heading = line.match(/^##\s+(R-\d{3})/u);
    if (heading) {
      current = heading[1];
      continue;
    }
    if (!current) continue;
    const entry = line.match(/^-\s+\*\*(\d{4}-\d{2}-\d{2}(?:T[^*]+)?)\*\*\s+(.+)$/u);
    if (!entry) continue;
    const time = entry[1];
    const previous = latest.get(current);
    if (!previous || time > previous.time) {
      latest.set(current, { time, text: entry[2] });
    }
  }
  return latest;
}

function parseFeedback(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/u)) {
    if (!/^\|\s*F-\d{3}\s*\|/u.test(line)) continue;
    const column = cells(line);
    const status = stripBackticks(column[8]);
    if (CLOSED_FEEDBACK.has(status)) continue;
    rows.push({
      id: column[0],
      at: column[1],
      quote: column[2],
      route: stripBackticks(column[4]),
      destination: stripBackticks(column[7]),
      status,
    });
  }
  return rows;
}

function pendingQuestions(questions, state) {
  // 本机状态文件可能不存在、也可能是别的形状：能认的照常认，认不出的按「没答过」算。
  const answers = Array.isArray(state?.answers) ? state.answers : [];
  const processed =
    state?.processed && typeof state.processed === 'object' ? state.processed : {};
  const ids = new Set(
    answers
      .map((entry) => entry?.id)
      .filter((id) => typeof id === 'string'),
  );
  return (Array.isArray(questions) ? questions : []).filter(
    (question) =>
      !question.closed &&
      !processed[question.id] &&
      !ids.has(question.id),
  );
}

async function loadAgents() {
  const directory = process.env.WORKBENCH_AGENTS_DIR ?? DEFAULT_AGENTS_DIR;
  let sessions;
  try {
    sessions = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    return {
      available: false,
      reason: `这台机器上没有运行记录（${error?.code ?? '读不到'}）`,
      running: [],
      finished: [],
    };
  }
  const records = [];
  for (const session of sessions) {
    if (!session.isDirectory()) continue;
    const sessionPath = path.join(directory, session.name);
    let agents;
    try {
      agents = await readdir(sessionPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const agent of agents) {
      if (!agent.isDirectory()) continue;
      const file = path.join(sessionPath, agent.name, 'metadata.json');
      if (!existsSync(file)) continue;
      const loaded = await readJson(file);
      if (!loaded.ok) continue;
      const raw = loaded.data;
      // 白名单：prompt / outputFile / taskOutputFile 一律不取。
      records.push({
        description: raw.description ?? '（没有描述）',
        status: raw.status ?? 'unknown',
        createdAt: raw.createdAt,
        completedAt: raw.completedAt,
        totalDurationMs: raw.totalDurationMs,
        usage: raw.usage,
        model: raw.profileSnapshot?.modelSelection?.modelId ?? '未记',
      });
    }
  }
  const running = records
    .filter((record) => record.status === 'running')
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const finished = records
    .filter((record) => record.status !== 'running')
    .sort((a, b) => String(b.completedAt ?? b.createdAt).localeCompare(String(a.completedAt ?? a.createdAt)))
    .slice(0, RECENT_FINISHED);
  return { available: true, reason: '', running, finished, total: records.length };
}

async function ghJson(args, stubName) {
  const stubDirectory = process.env.WORKBENCH_GH_STUB_DIR;
  if (stubDirectory) {
    const loaded = await readJson(path.join(stubDirectory, stubName));
    return loaded.ok
      ? { ok: true, data: loaded.data }
      : { ok: false, reason: `取不到（桩文件读不到：${loaded.reason}）` };
  }
  if (process.env.WORKBENCH_GH_MODE === 'off') {
    return { ok: false, reason: '取不到（本机不可用：WORKBENCH_GH_MODE=off）' };
  }
  try {
    const { stdout } = await execFileAsync('gh', args, {
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { ok: true, data: JSON.parse(stdout) };
  } catch (error) {
    return { ok: false, reason: `取不到（gh 调用失败：${error?.message ?? String(error)}）` };
  }
}

async function loadRemote() {
  const [prs, runs] = await Promise.all([
    ghJson(
      ['pr', 'list', '--limit', '30', '--json', 'number,title,state,isDraft,headRefName,url,createdAt,statusCheckRollup'],
      'pr.json',
    ),
    ghJson(
      ['run', 'list', '--limit', '10', '--json', 'databaseId,workflowName,event,status,conclusion,createdAt,updatedAt,url,displayTitle'],
      'run.json',
    ),
  ]);
  return { prs, runs };
}

async function loadCommit(root) {
  if (!root) return '取不到（找不到仓库根）';
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', root, 'rev-parse', '--short', 'HEAD'],
      { timeout: 5000 },
    );
    return stdout.trim();
  } catch {
    return '取不到（不是 git 仓库）';
  }
}

// ---------- 渲染 ----------

/** 某一类输入缺失时的一句话：只让对应那一块显示「取不到」，页面照常生成。 */
function unavailableLine(label, reason) {
  return `<p class="empty">${inline(label)}：取不到（${inline(reason)}）</p>`;
}

function waitingBlock({
  externals,
  acceptance,
  questions,
  poolReason,
  followUpsReason,
  questionsReason,
}) {
  const items = [];
  for (const item of externals) {
    items.push(`
      <article class="wait-card" data-waiting-item="external" data-external="${esc(item.id)}">
        <div class="wait-head"><span class="badge">外部输入</span><strong>${inline(item.item)}</strong></div>
        <p class="meta">从 ${inline(item.since ?? '日期未记')} 起在等</p>
        <p><b>你要做什么：</b>${inline(item.blockedBy)}</p>
        <p><b>点哪里：</b>${fileLink('HANDOFF/tasks/waiting-on-user.md', '等用户的事（台账）')}，密钥在应用「模型管理」页里填</p>
      </article>`);
  }
  for (const item of acceptance) {
    items.push(`
      <article class="wait-card" data-waiting-item="acceptance" data-accept="${esc(item.id)}">
        <div class="wait-head"><span class="badge badge-accept">等你验收</span><strong>${esc(item.id)} ${inline(item.name)}</strong></div>
        <p class="meta">最近跟进 ${inline(item.latest?.time ?? '未记')}</p>
        <p><b>现在能看到什么：</b>${inline(item.latest?.text ?? '见跟进记录')}</p>
        <p><b>你要做什么：</b>去应用里点验这一片，确认没问题就告诉我可以结掉。</p>
        <p><b>点哪里：</b>${fileLink(FOLLOW_UP_RELATIVE, `需求跟进记录里的 ${item.id} 小节`)}</p>
      </article>`);
  }
  for (const question of questions) {
    items.push(`
      <article class="wait-card" data-waiting-item="question" data-question="${esc(question.id)}">
        <div class="wait-head"><span class="badge badge-question">等你确认</span><strong>${esc(question.id)} ${inline(question.question)}</strong></div>
        <p class="meta">当前默认：${inline(question.default ?? '未写')}</p>
        <p><b>你要做什么：</b>选一个答案或自己写；没答复就按默认做。</p>
        <p><b>点哪里：</b><a href="${appHref('/dev/confirmations')}">待确认页 /main/dev/confirmations</a>（开发区），出处 ${fileLink(question.source ?? QUESTIONS_RELATIVE, question.source ?? '问题清单')}</p>
      </article>`);
  }
  const notices = [];
  if (poolReason) {
    notices.push(unavailableLine('外部输入与等你验收的需求', poolReason));
  } else if (followUpsReason) {
    notices.push(unavailableLine('待验收需求的最近跟进', followUpsReason));
  }
  if (questionsReason) {
    notices.push(unavailableLine('等你确认的问题', questionsReason));
  }
  const empty =
    items.length === 0 && notices.length === 0
      ? '<p class="empty">现在没有在等你的事。</p>'
      : '';
  return `<section data-section="waiting" id="waiting">
    <h2>1. 在等你的事</h2>
    <p class="lede">外部输入 ${externals.length} 条 · 等你验收 ${acceptance.length} 条 · 等你确认 ${questions.length} 条</p>
    ${notices.join('')}
    <div class="wait-grid">${items.join('')}${empty}</div>
    <p class="meta">入口：<a href="${appHref('/dev/confirmations')}">待确认页 /main/dev/confirmations</a>（开发区） · 台账 ${fileLink('HANDOFF/tasks/waiting-on-user.md', '等用户的事')}</p>
  </section>`;
}

function agentsBlock(agents) {
  if (!agents.available) {
    return `<section data-section="agents" id="agents"><h2>2. 子代理</h2><p class="empty">${inline(agents.reason)}</p></section>`;
  }
  const running = agents.running.map((record) => {
    const elapsed = duration(Date.now() - Date.parse(record.createdAt ?? ''));
    return `<li data-agent="running"><span class="pill pill-run">在跑</span> ${inline(record.description)}
      <span class="meta">${inline(record.model)} · 已跑 ${inline(elapsed)} · 起于 ${inline(record.createdAt)}</span></li>`;
  });
  const finished = agents.finished.map((record) => {
    const used = duration(record.totalDurationMs);
    const tokens = record.usage?.totalTokens ?? '—';
    return `<li data-agent="finished"><span class="pill">${inline(record.status)}</span> ${inline(record.description)}
      <span class="meta">${inline(record.model)} · 用了 ${inline(used)} · token ${inline(tokens)}</span></li>`;
  });
  const empty = running.length + finished.length === 0
    ? '<p class="empty">这台机器上没有运行记录。</p>'
    : '';
  return `<section data-section="agents" id="agents">
    <h2>2. 子代理</h2>
    <p class="lede">在跑 ${running.length} · 已结束 ${finished.length}（只显示最近 ${RECENT_FINISHED} 条；共读到 ${agents.total} 份运行记录）</p>
    <div class="scroll-x"><ul class="agent-list">${running.join('')}${finished.join('')}${empty}</ul></div>
  </section>`;
}

function toneOf(requirement) {
  const status = requirement.status;
  if (status === '需业务决策') return 'stuck';
  const externals = String(requirement.dependencies ?? '').match(/X-\d{2,3}/gu) ?? [];
  if (externals.some((id) => !RESOLVED_EXTERNALS.has(id))) return 'stuck';
  if (status === '实现中' || status === '待验收') return 'doing';
  return 'calm';
}

function boardBlock({ requirements, followUps, poolReason, followUpsReason }) {
  const heading = '<h2>3. 需求看板</h2>';
  if (poolReason) {
    return `<section data-section="board" id="board">${heading}${unavailableLine('需求看板', poolReason)}</section>`;
  }
  const groups = STATUSES.map((status) => {
    const cards = requirements
      .filter((item) => item.status === status)
      .map((item) => {
        const latest = followUps.get(item.id);
        return `<div class="card tone-${toneOf(item)}" data-requirement="${esc(item.id)}">
          <strong>${esc(item.id)}</strong><span>${inline(item.name)}</span>
          <span class="meta">${inline(item.weight)} · 跟进 ${inline(followUpsReason ? '取不到' : latest?.time ?? '未记')}</span>
        </div>`;
      })
      .join('');
    return `<div class="lane"><h3>${inline(status)} <small>${cards ? requirements.filter((item) => item.status === status).length : 0}</small></h3>${cards || '<p class="empty">无</p>'}</div>`;
  });
  const followUpNote = followUpsReason
    ? ` 最近跟进取不到（${inline(followUpsReason)}）。`
    : '';
  return `<section data-section="board" id="board">
    ${heading}
    <p class="lede">共 ${requirements.length} 条。颜色：卡住（等外部输入 / 需业务决策）、在途（实现中 / 待验收）、没事（其余）。${followUpNote}</p>
    <div class="lanes">${groups.join('')}</div>
  </section>`;
}

function remoteBlock(remote) {
  const prList = remote.prs.ok
    ? (Array.isArray(remote.prs.data) ? remote.prs.data : [])
        .map((pr) => {
          const rollup = (pr.statusCheckRollup ?? [])
            .map((check) => check.conclusion ?? check.state ?? '未知')
            .join('、');
          return `<li data-pr="${esc(pr.number)}"><a href="${esc(pr.url)}">#${inline(pr.number)} ${inline(pr.title)}</a>
            <span class="meta">${inline(pr.headRefName)} · ${inline(pr.state)}${pr.isDraft ? ' · 草稿' : ''} · 远端结果 ${inline(rollup || '未出')}</span></li>`;
        })
        .join('') || '<li class="empty">现在没有开着的合并请求。</li>'
    : `<li class="empty">${inline(remote.prs.reason)}</li>`;
  const runList = remote.runs.ok
    ? (Array.isArray(remote.runs.data) ? remote.runs.data : [])
        .map((run) => {
          const cancelled = run.conclusion === 'cancelled';
          const used = duration(Date.parse(run.updatedAt ?? '') - Date.parse(run.createdAt ?? ''));
          return `<li data-run="${esc(run.databaseId)}"${cancelled ? ' class="cancelled"' : ''}>
            <a href="${esc(run.url)}">${inline(run.displayTitle)}</a>
            <span class="meta">${inline(run.event)} · ${cancelled ? '已取消 · ' : ''}${inline(run.conclusion || run.status)} · 用了 ${inline(used)}</span></li>`;
        })
        .join('') || '<li class="empty">最近没有流水线运行。</li>'
    : `<li class="empty">${inline(remote.runs.reason)}</li>`;
  return `<section data-section="remote" id="remote">
    <h2>4. 合并请求与流水线</h2>
    <h3>开着的合并请求</h3><div class="scroll-x"><ul>${prList}</ul></div>
    <h3>最近十次流水线运行（取消的单独标出）</h3><div class="scroll-x"><ul>${runList}</ul></div>
  </section>`;
}

function feedbackBlock({ rows, reason }) {
  const heading = '<h2>5. 你提过的反馈</h2>';
  if (reason) {
    return `<section data-section="feedback" id="feedback">${heading}${unavailableLine('你提过的反馈', reason)}</section>`;
  }
  const items = rows.map((row) => `<li data-feedback="${esc(row.id)}">
    <strong>${inline(row.id)}</strong> <span class="meta">${inline(row.at)} · ${inline(row.status)}</span>
    <p>${inline(firstSentence(row.quote, 120))}</p>
    <span class="meta">去向：${inline(row.destination || row.route || '未记')}</span>
  </li>`);
  const empty = items.length === 0 ? '<li class="empty">现在没有没结掉的反馈。</li>' : '';
  return `<section data-section="feedback" id="feedback">
    ${heading}
    <p class="lede">没结掉 ${rows.length} 条（没写进台账的反馈不在这里）。</p>
    <div class="scroll-x"><ul class="feedback-list">${items.join('')}${empty}</ul></div>
  </section>`;
}

function render(data) {
  const sources = [
    '外部输入、待验收、看板卡片：需求池.md 的需求表与外部阻塞项表',
    '最近跟进时间、现在能看到什么：需求跟进记录.md',
    '等你确认的问题：HANDOFF/tasks/confirmations.json + 本机 .local/confirmations/state.json',
    '子代理：本机 ZCode 运行记录 metadata.json 的白名单字段（不含任务书正文）',
    '合并请求与流水线：生成时现场调 gh，取不到就在对应块标原因',
    '你提过的反馈：用户反馈台账.md 里没结掉的行',
  ].map((item) => `<li>${inline(item)}</li>`).join('');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>调度工作台 · 本机快照</title>
<style>
:root { color-scheme: light; --ink:#1f2430; --muted:#697386; --line:#e3e7ee; --stuck:#b42318; --doing:#1d6fb8; --calm:#4b5563; }
* { box-sizing:border-box; } body { margin:0 auto; padding:24px; max-width:1100px; color:var(--ink);
  overflow-wrap:anywhere;
  font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans CJK SC","Microsoft YaHei",sans-serif; }
h1 { font-size:26px; margin:0 0 4px; } h2 { font-size:20px; margin:28px 0 8px; }
h3 { font-size:16px; margin:18px 0 8px; } a { color:#1d6fb8; overflow-wrap:anywhere; }
.lede,.meta { color:var(--muted); font-size:13px; margin:4px 0; }
.wait-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(300px,1fr)); gap:12px; }
.scroll-x { max-width:100%; overflow-x: auto; }
.wait-card,.card { border:1px solid var(--line); border-radius:8px; padding:10px 12px; background:#fff; }
.wait-head { display:flex; gap:8px; align-items:baseline; }
.badge,.pill { font-size:12px; padding:1px 7px; border-radius:10px; background:#eef2f7; color:var(--muted); white-space:nowrap; }
.badge-accept { background:#e7f2ff; color:var(--doing); } .badge-question { background:#fff3e0; color:#915c08; }
.pill-run { background:#e7f7ee; color:#16794b; }
.agent-list,.feedback-list { list-style:none; padding:0; } .agent-list li,.feedback-list li { border-bottom:1px solid var(--line); padding:8px 0; }
.lanes { display:grid; grid-template-columns:repeat(auto-fill,minmax(160px,1fr)); gap:10px; }
.lane { border:1px solid var(--line); border-radius:8px; padding:8px; background:#fafbfc; }
.lane h3 { margin:0 0 8px; }
.card { margin-bottom:8px; display:flex; flex-direction:column; gap:2px; font-size:13px; }
.card strong { font-size:14px; } .tone-stuck { border-left:4px solid var(--stuck); }
.tone-doing { border-left:4px solid var(--doing); } .tone-calm { border-left:4px solid var(--calm); }
.cancelled { color:var(--stuck); } .empty { color:var(--muted); font-size:13px; }
footer { margin-top:32px; border-top:1px solid var(--line); padding-top:12px; color:var(--muted); font-size:12px; }
/* 手机：五块与看板各占一列；宽内容在自己块里滚（.scroll-x），整页不横向溢出。 */
@media (max-width: 720px) {
  body { padding:12px; }
  .wait-grid, .lanes { grid-template-columns: 1fr; }
}
</style>
</head>
<body>
<h1>调度工作台</h1>
<p class="lede">本机快照 · 只读 · 不实时 ${data.commit ? ` · 依据提交 ${inline(data.commit)}` : ''}</p>
${waitingBlock(data.waiting)}
${agentsBlock(data.agents)}
${boardBlock(data.board)}
${remoteBlock(data.remote)}
${feedbackBlock(data.feedback)}
<footer>
<p><b>生成时间：</b>${inline(data.generatedAt)} · <b>依据提交：</b>${inline(data.commit)}</p>
<p><b>数据取自：</b></p><ul>${sources}</ul>
</footer>
</body>
</html>
`;
}

async function openPage(filePath) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', filePath] : [filePath];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.unref();
  } catch {
    // 没有默认浏览器时不影响生成。
  }
}

async function main() {
  const root = repoRoot();
  // 显式把仓库根指到不存在的目录是测试用的失败开关：照旧退出 1，不生成一张看起来正常的空页。
  if (!root && process.env.WORKBENCH_REPO_ROOT) {
    process.stderr.write(`${NO_ROOT_REASON}。\n`);
    process.exitCode = 1;
    return;
  }

  // 每一类输入都可缺：找不到仓库根时三块写「取不到」，页面照常生成。
  const missing = { ok: false, reason: NO_ROOT_REASON };
  const [pool, followUpsText, feedbackText, questionsFile] = await Promise.all([
    root ? readText(path.join(root, POOL_RELATIVE)) : missing,
    root ? readText(path.join(root, FOLLOW_UP_RELATIVE)) : missing,
    root ? readText(path.join(root, FEEDBACK_RELATIVE)) : missing,
    root ? readJson(path.join(root, QUESTIONS_RELATIVE), []) : missing,
  ]);
  // 本机确认状态本来就可能不存在：缺了就按「一条都没处理过」算，不算取不到。
  const noState = { ok: true, data: { answers: [], processed: {} } };
  const stateFile = root
    ? await readJson(path.join(root, STATE_RELATIVE), noState.data)
    : noState;

  const { requirements, externals } = pool.ok ? parsePool(pool.text) : { requirements: [], externals: [] };
  const followUps = followUpsText.ok ? parseFollowUps(followUpsText.text) : new Map();
  const unresolved = feedbackText.ok ? parseFeedback(feedbackText.text) : [];
  const questions = questionsFile.ok && stateFile.ok
    ? pendingQuestions(questionsFile.data, stateFile.data)
    : [];
  const acceptance = requirements
    .filter((item) => item.status === '待验收')
    .map((item) => ({ ...item, latest: followUps.get(item.id) }));

  const [agents, remote, commit] = await Promise.all([
    loadAgents(),
    loadRemote(),
    loadCommit(root),
  ]);

  const html = render({
    generatedAt: stamp(),
    commit,
    waiting: {
      externals,
      acceptance,
      questions,
      poolReason: pool.ok ? undefined : pool.reason,
      followUpsReason: followUpsText.ok ? undefined : followUpsText.reason,
      questionsReason: questionsFile.ok ? undefined : questionsFile.reason,
    },
    agents,
    board: {
      requirements,
      followUps,
      poolReason: pool.ok ? undefined : pool.reason,
      followUpsReason: followUpsText.ok ? undefined : followUpsText.reason,
    },
    remote,
    feedback: {
      rows: unresolved,
      reason: feedbackText.ok ? undefined : feedbackText.reason,
    },
  });

  // 找不到仓库根时退到当前目录：端点就是从仓库根启动脚本的，页面仍落在它读的位置。
  const outputRoot = root ?? path.resolve(process.cwd());
  const output = path.join(outputRoot, OUTPUT_RELATIVE);
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, html, 'utf8');
  process.stdout.write(`${output}\n`);

  if (process.argv.includes('--open')) await openPage(output);
}

await main();
