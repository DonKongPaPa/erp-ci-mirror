import type { LabelFontSize } from '#lib/label-templates';

/**
 * R019-07：打印视图的排布参数。纸张固定 A4 纵向，页边距 8 毫米，
 * 标签之间 2 毫米。每页能放几列 × 几行由模板的毫米宽高决定，
 * 不靠人手调；超出一页就分页。
 */
export const LABEL_PAPER = {
  widthMm: 210,
  heightMm: 297,
  marginMm: 8,
  gapMm: 2,
} as const;

export interface LabelLayout {
  readonly columns: number;
  readonly rows: number;
  readonly perPage: number;
}

/** 向下取整，至少 1 列 / 1 行：模板再大也至少在一页上放一个。 */
export function labelLayout(widthMm: number, heightMm: number): LabelLayout {
  const usableWidth = LABEL_PAPER.widthMm - LABEL_PAPER.marginMm * 2;
  const usableHeight = LABEL_PAPER.heightMm - LABEL_PAPER.marginMm * 2;
  const columns = Math.max(
    1,
    Math.floor((usableWidth + LABEL_PAPER.gapMm) / (widthMm + LABEL_PAPER.gapMm)),
  );
  const rows = Math.max(
    1,
    Math.floor((usableHeight + LABEL_PAPER.gapMm) / (heightMm + LABEL_PAPER.gapMm)),
  );
  return { columns, rows, perPage: columns * rows };
}

/** 把总份数切成每页一组；份数不丢张。 */
export function labelPages(copies: number, perPage: number): readonly number[][] {
  const total = Math.max(1, Math.trunc(copies));
  const size = Math.max(1, Math.trunc(perPage));
  const pages: number[][] = [];
  for (let start = 0; start < total; start += size) {
    pages.push(Array.from({ length: Math.min(size, total - start) }, (_, index) => start + index));
  }
  return pages;
}

export const labelFontAttributes: Readonly<Record<LabelFontSize, string>> = {
  small: 'small',
  medium: 'medium',
  large: 'large',
};

/** 屏幕预览的毫米 → CSS 像素（96dpi）；打印不用这个换算。 */
export const MM_TO_PX = 96 / 25.4;

/**
 * 窄视口下把整张纸缩到容器宽度：只缩屏幕预览，打印由 @media print 恢复 1。
 * 容器宽度量不到（0 / 非有限数）时不缩，避免首帧把纸缩没。
 */
export function previewScale(availableWidthPx: number, paperWidthMm: number): number {
  if (!Number.isFinite(availableWidthPx) || availableWidthPx <= 0) return 1;
  return Math.min(1, availableWidthPx / (paperWidthMm * MM_TO_PX));
}

export const COPIES_MIN = 1;
export const COPIES_MAX = 200;

export function validCopies(value: string): number | undefined {
  if (!/^\d+$/u.test(value.trim())) return undefined;
  const parsed = Number(value.trim());
  return Number.isInteger(parsed) && parsed >= COPIES_MIN && parsed <= COPIES_MAX
    ? parsed
    : undefined;
}
