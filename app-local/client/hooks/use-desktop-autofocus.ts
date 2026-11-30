import { useEffect, useRef, type RefObject } from 'react';

const DESKTOP_QUERY = '(min-width: 768px)';

/**
 * 表单渲染完成后把焦点放到第一个必填文本框，只在桌面生效：手机上自动弹键盘会挡住
 * 正文（R-101 的口径）。ref 直接挂在那个输入框上，不扫描容器，免得焦点落到前置的
 * 单选项上；没有输入框时什么也不做。
 *
 * jsdom 里 Radix 自己也会聚焦首个可聚焦项，所以给被聚焦的输入打一个 data-autofocus
 * 标记，测试据此区分「本次自动聚焦」与外壳的默认落点。
 */
export function useDesktopAutofocus(): RefObject<HTMLInputElement | null> {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    if (!window.matchMedia(DESKTOP_QUERY).matches) return;
    // 排在外壳（Dialog / RouteDialog）自己的自动聚焦之后；弹层内容可能比这一层晚挂载，
    // 所以到帧里再读 ref，并留几帧余量，而不是在 effect 里读一次就算。
    let frame = 0;
    let tries = 0;
    const attempt = (): void => {
      const input = ref.current;
      if (input) {
        input.dataset.autofocus = '';
        input.focus();
        return;
      }
      if (tries++ < 4) frame = window.requestAnimationFrame(attempt);
    };
    frame = window.requestAnimationFrame(attempt);
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return ref;
}
