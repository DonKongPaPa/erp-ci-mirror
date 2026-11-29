import type { LucideIcon } from 'lucide-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect } from 'vitest';

/** 同一图标在 DOM 与静态渲染里的 path 完全一致；不依赖类名的拼写。 */
function paths(html: string): readonly string[] {
  return [...html.matchAll(/<path\b[^>]*\bd="([^"]+)"/gu)].map(
    (match) => match[1]!,
  );
}

/** 断按钮带 data-icon 的动作图标，且与映射表给这个动作的图标一致。 */
export function expectActionIcon(
  button: HTMLElement,
  icon: LucideIcon,
  label: string,
): void {
  const svg = button.querySelector<SVGSVGElement>('[data-icon="inline-start"]');
  expect(svg, `${label} 没有 data-icon="inline-start" 的动作图标`).not.toBeNull();
  const expected = paths(renderToStaticMarkup(createElement(icon)));
  expect(expected.length, `${label} 的期望图标没有 path`).toBeGreaterThan(0);
  expect(paths(svg!.outerHTML), `${label} 的图标与映射表不一致`).toEqual(
    expected,
  );
}
