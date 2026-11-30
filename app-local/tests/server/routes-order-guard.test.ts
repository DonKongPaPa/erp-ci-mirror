// @vitest-environment node
/**
 * 路由顺序守门：带请求体（json）或查询串（query）的端点，授权必须先于参数校验。
 * 路径参数校验 `apiValidator('param', …)` 允许在授权之前。
 *
 * 识别规则（本文件顶部固定，便于复查）：
 * 1. 解析 `app-local/server/routes/**` 中所有 `router.<get|post|put|patch|delete>(…)` 调用；
 *    第一个参数是 HTTP 路径，其余参数按出现顺序构成中间件链。
 * 2. 「请求体/查询校验」= 任意参数（含处理函数）里对 `apiValidator('json'|'query', …)` 的调用。
 * 3. 「授权」= 任意参数里对授权函数的调用。授权函数集合按两步得到：
 *    a) 路由文件中函数体（可传递）调用了 `context.get('authz').authorize(...)` 的函数；
 *    b) 名字以 `authorize` / `require` / `allowedResources` / `load` 开头的函数；
 *    排除 `requireOrigin`（只校验请求来源）、`requireSignInSession`（认证，挂在 router.use）、
 *    `assertItemVisible`（数据可见性，不是权限判定）。
 *    授权发生在处理函数体内也算：处理函数本身就是中间件链上的最后一个参数。
 * 4. 违规 = 第一个校验参数的下标 < 第一个授权参数的下标（没有授权参数同样违规）。
 * 5. 豁免必须带理由；豁免键为 `文件|HTTP 方法|路径源码文本`。
 *
 * 本测试只读 app-local 内的文件，不连库，留在 CI 脱敏镜像里。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

const appRoot = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const routesDir = path.join(appRoot, 'server', 'routes');

interface Exemption {
  readonly file: string;
  readonly method: string;
  readonly path: string;
  readonly reason: string;
}

/** 每项必须写清理由；#482 的豁免在该分支合并、端点改好后删除。 */
const EXEMPTIONS: readonly Exemption[] = [
  {
    file: 'code-availability.ts',
    method: 'GET',
    path: "'/code-availability'",
    reason: '授权目标由已校验的 query.type 决定；要在校验前授权得重设授权契约，留待设计裁决。',
  },
  {
    file: 'reconciliation.ts',
    method: 'GET',
    path: 'path',
    reason: '两个窄读端点按已校验的 query.kind 选资源授权，前置需要粗粒度预授权，留待设计裁决。',
  },
  {
    file: 'dev-account-switcher.ts',
    method: 'POST',
    path: "'/dev-tools/switch-account'",
    reason: '仅开发环境注册的调试端点，路由内没有授权判定；是否纳入由产品决定。',
  },
  {
    file: 'approvals.ts',
    method: 'POST',
    path: "'/approvals/:id/assign'",
    reason: '#482 正在改这条指派端点；该分支合并、端点改好后删除本豁免。',
  },
];

function calleeName(node: ts.Node): string | null {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return null;
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function sourceFiles(): ReadonlyMap<string, ts.SourceFile> {
  const result = new Map<string, ts.SourceFile>();
  for (const name of readdirSync(routesDir).filter((name) => name.endsWith('.ts')).sort()) {
    const file = path.join(routesDir, name);
    result.set(name, ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));
  }
  return result;
}

const NON_AUTH = new Set(['requireOrigin', 'requireSignInSession', 'assertItemVisible']);

function authorizationNames(files: ReadonlyMap<string, ts.SourceFile>): Set<string> {
  const bodies = new Map<string, Set<string>>();
  const direct = new Set<string>();
  for (const sf of files.values()) {
    walk(sf, (node) => {
      let name: string | null = null;
      if (ts.isFunctionDeclaration(node) && node.name) name = node.name.text;
      else if (
        ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
      ) name = node.name.text;
      if (name === null || NON_AUTH.has(name)) return;
      const calls = new Set<string>();
      let authorizes = false;
      walk(node, (inner) => {
        if (!ts.isCallExpression(inner)) return;
        const called = calleeName(inner.expression);
        if (called) calls.add(called);
        if (
          ts.isPropertyAccessExpression(inner.expression) &&
          inner.expression.name.text === 'authorize' &&
          /authz/.test(inner.expression.expression.getText())
        ) authorizes = true;
      });
      bodies.set(name, calls);
      if (authorizes) direct.add(name);
    });
  }
  const names = new Set(direct);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, calls] of bodies) {
      if (names.has(name)) continue;
      for (const called of calls) {
        if (names.has(called)) { names.add(name); changed = true; break; }
      }
    }
  }
  for (const name of bodies.keys()) {
    if (!NON_AUTH.has(name) && /^(authorize|require|allowedResources|load)/.test(name)) names.add(name);
  }
  return names;
}

function validatorKind(arg: ts.Expression): 'json' | 'query' | null {
  let kind: 'json' | 'query' | null = null;
  walk(arg, (node) => {
    if (kind !== null || !ts.isCallExpression(node) || calleeName(node.expression) !== 'apiValidator') return;
    const first = node.arguments[0];
    if (first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) {
      if (first.text === 'json' || first.text === 'query') kind = first.text;
    }
  });
  return kind;
}

function hasAuthorization(arg: ts.Expression, names: ReadonlySet<string>): boolean {
  let found = false;
  walk(arg, (node) => {
    if (found || !ts.isCallExpression(node)) return;
    const called = calleeName(node.expression);
    if (called && !NON_AUTH.has(called) && names.has(called)) found = true;
    if (
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'authorize' &&
      /authz/.test(node.expression.expression.getText())
    ) found = true;
  });
  return found;
}

const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);

interface Violation {
  readonly file: string;
  readonly line: number;
  readonly method: string;
  readonly path: string;
  readonly validator: string;
  readonly authorization: string;
}

function violations(): Violation[] {
  const files = sourceFiles();
  const names = authorizationNames(files);
  const found: Violation[] = [];
  for (const [file, sf] of files) {
    walk(sf, (node) => {
      if (
        !ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) ||
        !ts.isIdentifier(node.expression.expression) ||
        node.expression.expression.text !== 'router' ||
        !METHODS.has(node.expression.name.text)
      ) return;
      const args = [...node.arguments];
      let validatorIndex = -1;
      let authIndex = -1;
      let kind: string = '';
      args.forEach((arg, index) => {
        if (validatorIndex === -1) {
          const k = validatorKind(arg);
          if (k !== null) { validatorIndex = index; kind = k; }
        }
        if (authIndex === -1 && hasAuthorization(arg, names)) authIndex = index;
      });
      if (validatorIndex === -1) return;
      if (authIndex >= 0 && validatorIndex >= authIndex) return;
      found.push({
        file,
        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        method: node.expression.name.text.toUpperCase(),
        path: args[0]?.getText(sf) ?? '?',
        validator: `${kind}@参数${validatorIndex}`,
        authorization: authIndex >= 0 ? `参数${authIndex}` : '无',
      });
    });
  }
  return found;
}

function describeViolations(items: readonly Violation[]): string {
  return items.map((item) =>
    `${item.file}:${item.line}  ${item.method} ${item.path}  ${item.validator} < 授权(${item.authorization})`,
  ).join('\n');
}

describe('路由：先授权后校验请求体/查询串', () => {
  it('每条带 json/query 校验的路由都有更早的授权中间件', () => {
    const exemptionKeys = new Set(EXEMPTIONS.map((entry) => `${entry.file}|${entry.method}|${entry.path}`));
    const unexempted = violations().filter((item) => !exemptionKeys.has(`${item.file}|${item.method}|${item.path}`));
    expect(unexempted, `下列端点先校验了请求体/查询串再授权：\n${describeViolations(unexempted)}`).toEqual([]);
  });

  it('豁免项每条都带理由', () => {
    for (const entry of EXEMPTIONS) {
      expect(entry.reason.trim().length, `${entry.file} ${entry.method} ${entry.path} 缺理由`).toBeGreaterThan(0);
    }
  });
});
