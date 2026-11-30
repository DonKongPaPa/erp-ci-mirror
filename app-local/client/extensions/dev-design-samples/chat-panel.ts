/** 框架 `ChatPanelState` 的同形状态（打样页自己的副本；真接面板时换成框架的 store）。 */
export type ChatPanelMode = 'docked' | 'expanded';
export type ChatPanelView = 'chat' | 'history';

export interface ChatPanelState {
  readonly open: boolean;
  readonly mode: ChatPanelMode;
  readonly view: ChatPanelView;
  readonly conversationId: string | null;
}

export const CHAT_PANEL_STORAGE_KEY = 'nocobase:agents-chat-panel';

export const INITIAL_PANEL_STATE: ChatPanelState = {
  open: false,
  mode: 'docked',
  view: 'chat',
  conversationId: null,
};

export function readPanelState(): ChatPanelState {
  try {
    const raw =
      typeof sessionStorage === 'undefined'
        ? null
        : sessionStorage.getItem(CHAT_PANEL_STORAGE_KEY);
    if (!raw) return INITIAL_PANEL_STATE;
    const parsed = JSON.parse(raw) as Partial<ChatPanelState>;
    return {
      open: parsed.open === true,
      mode: parsed.mode === 'expanded' ? 'expanded' : 'docked',
      view: parsed.view === 'history' ? 'history' : 'chat',
      conversationId:
        typeof parsed.conversationId === 'string'
          ? parsed.conversationId
          : null,
    };
  } catch {
    return INITIAL_PANEL_STATE;
  }
}

export function writePanelState(state: ChatPanelState): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(CHAT_PANEL_STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // 隐私模式或存储满：面板照常能用，只是刷新后不恢复。
  }
}
