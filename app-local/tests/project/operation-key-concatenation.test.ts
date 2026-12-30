// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * 操作键拼接守门（R-067 一级缺陷）。
 *
 * 服务端 executeIdempotentMutation 要求 Idempotency-Key 严格匹配
 * `13 位毫秒时间戳 + UUIDv4`（不允许任何后缀）。
 * 框架提供 `deriveSubmissionKey(groupKey, fixedStepLabel)` 派生同一次投递里的子操作键；
 * 手工对操作键做字符串拼接（如 `${key}:version`）会固定 400 INVALID_OPERATION_KEY。
 *
 * 这里用 TypeScript AST 扫 app-local/client 的源码，只在发现「操作键被拼进模板字符串 /
 * 加号 / concat」时变红，并给出文件与行号。
 */
const appRoot = path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../..',
);
const clientRoot = path.join(appRoot, 'client');

const FIXED_KEY_NAMES = new Set([
  'idempotencyKey',
  'operationKey',
  'submissionKey',
  'groupKey',
]);
const KEY_FACTORIES = new Set(['createOperationKey', 'deriveSubmissionKey']);

export interface Finding {
  readonly file: string;
  readonly line: number;
  readonly snippet: string;
}

function isValueReference(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  if (parent === undefined) return true;
  if (ts.isPropertyAccessExpression(parent) && parent.name === identifier) {
    // row.idempotencyKey 是读取操作键；固定名的属性读取算，裸 key 的不算。
    return FIXED_KEY_NAMES.has(identifier.text);
  }
  if (ts.isPropertyAssignment(parent) && parent.name === identifier)
    return false;
  if (ts.isPropertySignature(parent) && parent.name === identifier)
    return false;
  if (ts.isMethodDeclaration(parent) && parent.name === identifier)
    return false;
  if (ts.isBindingElement(parent) && parent.propertyName === identifier)
    return false;
  return true;
}

function containsOperationKey(
  node: ts.Node,
  keys: ReadonlySet<string>,
): boolean {
  let found = false;
  const visit = (inner: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(inner)) {
      if (keys.has(inner.text) && isValueReference(inner)) {
        found = true;
        return;
      }
    }
    if (ts.isCallExpression(inner)) {
      const callee = ts.isIdentifier(inner.expression)
        ? inner.expression.text
        : ts.isPropertyAccessExpression(inner.expression)
          ? inner.expression.name.text
          : undefined;
      if (callee !== undefined && KEY_FACTORIES.has(callee)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(inner, visit);
  };
  visit(node);
  return found;
}

export function findOperationKeyConcatenations(
  sourceText: string,
  fileName: string,
): Finding[] {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const report = (node: ts.Node, reason: string): void => {
    const line =
      sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line +
      1;
    const id = `${line}:${reason}`;
    if (seen.has(id)) return;
    seen.add(id);
    const text = node.getText(sourceFile).replace(/\s+/gu, ' ').slice(0, 160);
    findings.push({ file: fileName, line, snippet: `${reason}：${text}` });
  };

  // 记下 submission.run(input, callback) 的回调第一参（操作键）名，
  // 只在该回调作用域内把裸 key 当作操作键，避免把表单行 key、路由 key 误判。
  const callbackKeys = new WeakMap<ts.Node, readonly string[]>();
  const collectCallbackKeys = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'run' &&
      /(?:^|\.)[A-Za-z0-9_]*submission$/iu.test(
        node.expression.expression.getText(sourceFile),
      )
    ) {
      const execute = node.arguments[1];
      if (
        execute !== undefined &&
        (ts.isArrowFunction(execute) || ts.isFunctionExpression(execute)) &&
        execute.parameters.length > 0
      ) {
        const parameter = execute.parameters[0]?.name;
        if (parameter !== undefined && ts.isIdentifier(parameter)) {
          callbackKeys.set(execute, [parameter.text]);
        }
      }
    }
    ts.forEachChild(node, collectCallbackKeys);
  };
  collectCallbackKeys(sourceFile);

  const visit = (node: ts.Node, inheritedKeys: ReadonlySet<string>): void => {
    let keys = inheritedKeys;
    const extra = callbackKeys.get(node);
    if (extra !== undefined) {
      keys = new Set([...keys, ...extra]);
    }

    if (ts.isTemplateExpression(node)) {
      const hasLiteralText =
        node.head.text !== '' ||
        node.templateSpans.some((span) => span.literal.text !== '');
      if (
        hasLiteralText &&
        node.templateSpans.some((span) =>
          containsOperationKey(span.expression, keys),
        )
      ) {
        report(node, '对操作键做了模板字符串拼接');
      }
    } else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (
        (operator === ts.SyntaxKind.PlusToken ||
          operator === ts.SyntaxKind.PlusEqualsToken) &&
        (containsOperationKey(node.left, keys) ||
          containsOperationKey(node.right, keys))
      ) {
        report(node, '对操作键做了加号拼接');
      }
    } else if (ts.isCallExpression(node)) {
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'concat' &&
        containsOperationKey(node.expression.expression, keys)
      ) {
        report(node, '对操作键做了 concat 拼接');
      }
    }
    ts.forEachChild(node, (child) => visit(child, keys));
  };
  visit(sourceFile, FIXED_KEY_NAMES);
  return findings;
}

function clientSourceFiles(): string[] {
  return readdirSync(clientRoot, { recursive: true })
    .map(String)
    .filter((name) => /\.tsx?$/u.test(name))
    .sort();
}

describe('操作键拼接守门', () => {
  it('app-local/client 不对操作键做字符串拼接', () => {
    const findings = clientSourceFiles().flatMap((name) => {
      const file = `client/${name.split(path.sep).join('/')}`;
      return findOperationKeyConcatenations(
        readFileSync(path.join(clientRoot, name), 'utf8'),
        file,
      );
    });
    expect(
      findings.map(
        (finding) => `${finding.file}:${finding.line}: ${finding.snippet}`,
      ),
      '操作键必须原样传递或用 deriveSubmissionKey(groupKey, label) 派生；手工拼接后缀会被服务端 400 INVALID_OPERATION_KEY 拒绝',
    ).toEqual([]);
  });

  it('能认出模板字符串、加号、concat 与 createOperationKey 结果的拼接并给出行号', () => {
    const source = [
      'async function submit(submission, client) {',
      '  await submission.run({}, async (key) => {',
      '    await client.create({}, `${key}:version`);',
      '    await client.change({}, key + ":change");',
      '    await client.other({}, key.concat(":x"));',
      '    await client.last({}, idempotencyKey + "-suffix");',
      '  });',
      '}',
      'const manual = createOperationKey() + ":version";',
      'const derived = deriveSubmissionKey(idempotencyKey, "version");',
      'const single = `${idempotencyKey}`;',
      'const row = `${formId}-${line.key}`;',
      'const route = `${encodeURIComponent(row.original.key)}/edit`;',
      '// key + params in a comment',
      'const headers = { "Idempotency-Key": idempotencyKey };',
    ].join('\n');
    const findings = findOperationKeyConcatenations(source, 'sample.ts');
    expect(findings.map((finding) => finding.line)).toEqual([3, 4, 5, 6, 9]);
  });

  it('原样传键、deriveSubmissionKey 与普通业务 key 不误报', () => {
    const source = [
      'const derived = deriveSubmissionKey(key, "version");',
      'const headers = { "Idempotency-Key": key };',
      'const plain = key;',
      'const row = `${formId}-${line.key}`;',
      'const route = `${encodeURIComponent(row.original.key)}/edit`;',
      'const sorted = Object.keys(rows).join(",");',
      'const label = key === undefined ? "a" : "b";',
      'const scope = `${session?.user.id}:settings:role:${key}`;',
      'const uuid = createUuid();',
    ].join('\n');
    expect(findOperationKeyConcatenations(source, 'sample.ts')).toEqual([]);
  });
});
