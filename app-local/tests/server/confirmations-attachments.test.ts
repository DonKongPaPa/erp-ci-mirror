// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import {
  appendAnswer,
  buildSnapshot,
  InvalidConfirmationList,
  parseQuestionList,
  parseStateFile,
} from '../../server/dev-tools/confirmations.js';
import {
  asAnswerAttachment,
  asConfirmationLink,
  asQuestionAttachment,
  CONFIRMATION_ATTACHMENT_MAX_BYTES,
  imageUploadError,
  sanitizeAttachmentName,
} from '../../server/dev-tools/confirmations-validation.mjs';
import {
  FIXTURE_QUESTIONS,
  FIXTURE_STATE,
} from '../fixtures/confirmations.js';

/**
 * 附图与链接的形状与魔数校验：服务端、脚本、页面共用 confirmations-validation.mjs。
 * 魔数用字节而不是后缀判断，光看 `image/png` 声明或 `.png` 后缀不算通过。
 */

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const WEBP = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);
const EXE = Uint8Array.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);

function upload(name: string, type: string, bytes: Uint8Array, size = bytes.length) {
  return { name, type, size, bytes };
}

describe('附图上传校验：扩展名、魔数、大小', () => {
  it('png / jpg / webp 的合法魔数都收，声明与后缀要一致', () => {
    expect(imageUploadError(upload('样本.png', 'image/png', PNG))).toBeNull();
    expect(imageUploadError(upload('样本.JPG', 'image/jpeg', JPEG))).toBeNull();
    expect(imageUploadError(upload('样本.webp', 'image/webp', WEBP))).toBeNull();
  });

  it('非图片后缀与非图片魔数被拒，声明是图片也不行', () => {
    expect(imageUploadError(upload('样本.exe', 'image/png', PNG))).not.toBeNull();
    expect(imageUploadError(upload('样本.png', 'image/png', EXE))).not.toBeNull();
    expect(
      imageUploadError(upload('样本.png', 'application/octet-stream', PNG)),
    ).not.toBeNull();
  });

  it('超过 5 MiB 被拒，恰好 5 MiB 收', () => {
    const max = CONFIRMATION_ATTACHMENT_MAX_BYTES;
    expect(
      imageUploadError(upload('大图.png', 'image/png', PNG, max + 1)),
    ).not.toBeNull();
    expect(imageUploadError(upload('大图.png', 'image/png', PNG, max))).toBeNull();
  });

  it('文件名清洗掉路径分隔符与控制字符，保留可读原名', () => {
    expect(sanitizeAttachmentName('../../etc/passwd.png')).toBe('passwd.png');
    expect(sanitizeAttachmentName('样本\u0000图.png')).toBe('样本图.png');
    expect(sanitizeAttachmentName('')).toBe('image');
  });
});

describe('清单与答复里的附件、链接形状', () => {
  const attachment = {
    file: '.local/confirmations/attachments/QA-01/样本.png',
    name: '样本.png',
  };
  const link = { title: '比价界面', url: 'https://example.test/pricing' };

  it('清单可选 attachments/links 读进来，严格模式拦坏形状', () => {
    const questions = parseQuestionList(
      JSON.stringify(
        FIXTURE_QUESTIONS.map((item) =>
          item.id === 'QA-01'
            ? { ...item, attachments: [attachment], links: [link] }
            : item,
        ),
      ),
    );
    expect(questions[0]?.attachments).toEqual([attachment]);
    expect(questions[0]?.links).toEqual([link]);
    expect(
      () =>
        parseQuestionList(
          JSON.stringify([
            { ...FIXTURE_QUESTIONS[0], attachments: [{ file: '../x.png' }] },
          ]),
          { strictExtras: true },
        ),
    ).toThrow(InvalidConfirmationList);
  });

  it('链接只收 http / https；javascript、ftp 与非字符串被拒', () => {
    expect(asConfirmationLink(link)).toEqual(link);
    expect(asConfirmationLink({ title: 'x', url: 'http://example.test' })).toEqual({
      title: 'x',
      url: 'http://example.test',
    });
    expect(
      asConfirmationLink({ title: 'x', url: 'javascript:alert(1)' }),
    ).toBeUndefined();
    expect(asConfirmationLink({ title: 'x', url: 'ftp://example.test' })).toBeUndefined();
    expect(asConfirmationLink({ title: '', url: 'https://example.test' })).toBeUndefined();
  });

  it('站内链接 /main/... 放行，//evil、/../ 与 javascript: 仍被拒', () => {
    const internal = { title: '打开打样页', url: '/main/dev/design-samples/price-compare' };
    expect(asConfirmationLink(internal)).toEqual(internal);
    for (const url of [
      '//evil.example.test',
      '/main/../evil',
      '/main/dev/..//evil',
      'javascript:alert(1)',
      '/main\\evil',
    ]) {
      expect(asConfirmationLink({ title: 'x', url })).toBeUndefined();
    }
    expect(
      asConfirmationLink({ title: 'x', url: 'https://example.test/ok' }),
    ).toBeDefined();
  });

  it('答复附图只认相对路径、合法后缀、整数大小和时刻；题号对不上就丢掉', () => {
    const stored = {
      ...attachment,
      size: 1024,
      at: '2026-11-30T09:00:00+08:00',
    };
    expect(asAnswerAttachment(stored, 'QA-01')).toEqual(stored);
    expect(asAnswerAttachment(stored, 'QA-02')).toBeUndefined();
    expect(asAnswerAttachment({ ...stored, size: -1 }, 'QA-01')).toBeUndefined();
    expect(
      asAnswerAttachment({ ...stored, size: CONFIRMATION_ATTACHMENT_MAX_BYTES + 1 }, 'QA-01'),
    ).toBeUndefined();
    expect(asAnswerAttachment({ ...stored, file: '../../etc/passwd' }, 'QA-01')).toBeUndefined();
  });

  it('state.json 读出时只留合法附件与链接，坏条目丢掉', () => {
    const state = parseStateFile(
      JSON.stringify({
        answers: [
          {
            id: 'QA-01',
            answer: '本地盘',
            at: 't1',
            attachments: [
              {
                file: '.local/confirmations/attachments/QA-01/样本.png',
                name: '样本.png',
                size: 10,
                at: 't1',
              },
              { file: '../bad.png', name: 'bad', size: 10, at: 't1' },
            ],
            links: [link, { title: 'x', url: 'javascript:alert(1)' }],
          },
        ],
        processed: {},
      }),
    );
    expect(state.answers[0]?.attachments).toHaveLength(1);
    expect(state.answers[0]?.links).toEqual([link]);
  });

  it('答复正文不变，附件与链接只作为新字段追加', () => {
    const stored = {
      file: '.local/confirmations/attachments/QA-01/样本.png',
      name: '样本.png',
      size: 10,
      at: 't1',
    };
    const next = appendAnswer(FIXTURE_STATE, 'QA-01', '本地盘', '备注', 't2', [stored], [link]);
    expect(next.answers.at(-1)).toEqual({
      id: 'QA-01',
      answer: '本地盘',
      note: '备注',
      at: 't2',
      attachments: [stored],
      links: [link],
    });
    const snapshot = buildSnapshot(
      FIXTURE_QUESTIONS.map((item) =>
        item.id === 'QA-01' ? { ...item, attachments: [attachment], links: [link] } : item,
      ),
      next,
      't3',
    );
    const item = snapshot.questions.find((entry) => entry.id === 'QA-01');
    expect(item?.attachments).toEqual([attachment]);
    expect(item?.latestAnswer?.attachments).toEqual([stored]);
    expect(item?.latestAnswer?.links).toEqual([link]);
  });
});

describe('复核 R570：长度上限与坏清单条目隔离', () => {
  it('链接标题 200、地址 2048 为上限，超长被拒', () => {
    expect(
      asConfirmationLink({ title: 'x'.repeat(200), url: 'https://example.test' }),
    ).toBeDefined();
    expect(
      asConfirmationLink({ title: 'x'.repeat(201), url: 'https://example.test' }),
    ).toBeUndefined();
    expect(
      asConfirmationLink({ title: 'x', url: `https://example.test/${'a'.repeat(2100)}` }),
    ).toBeUndefined();
  });

  it('落盘名超过 200 字符不再被当成合法相对路径', () => {
    const file = `.local/confirmations/attachments/QA-01/${'a'.repeat(201)}.png`;
    expect(asQuestionAttachment({ file, name: '长名.png' }, 'QA-01')).toBeUndefined();
  });

  it('一条坏附件只让该题不显示附件，别的题与题目本身照常返回，并记服务端日志', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const questions = parseQuestionList(
        JSON.stringify(
          FIXTURE_QUESTIONS.map((item) =>
            item.id === 'QA-01'
              ? { ...item, attachments: [{ file: '../bad.png' }] }
              : item.id === 'QA-02'
                ? {
                    ...item,
                    attachments: [
                      {
                        file: '.local/confirmations/attachments/QA-02/ok.png',
                        name: 'ok.png',
                      },
                    ],
                  }
                : item,
          ),
        ),
      );
      expect(questions).toHaveLength(4);
      expect(questions[0]?.question).toBe(FIXTURE_QUESTIONS[0]?.question);
      expect(questions[0]?.attachments).toBeUndefined();
      expect(questions[1]?.attachments).toHaveLength(1);
      expect(spy).toHaveBeenCalledWith(
        expect.stringContaining('QA-01 的 attachments 格式不对'),
      );
    } finally {
      spy.mockRestore();
    }
  });
});
