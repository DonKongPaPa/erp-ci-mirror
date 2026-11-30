/**
 * R-008 S2b：上传文件头（魔数）校验，做法对齐意见反馈面板截图上传的既有实现
 * （`server/dev-tools/feedback-files.ts` 的前几个字节判断），不引入新依赖。
 *
 * 声明的类型与扩展名都要对得上文件头，四种类型各验自己的魔数。
 * PDF 是这一片新增的第四种：既有截图上传只收三种图片，这里按配置的类型清单补上。
 */
export function matchesAttachmentMagic(
  bytes: Uint8Array,
  declaredType: string,
  extension: string,
): boolean {
  const head = Array.from(bytes.slice(0, 12));
  switch (declaredType) {
    case 'image/png':
      return extension === 'png' &&
        head.slice(0, 8).join(',') === '137,80,78,71,13,10,26,10';
    case 'image/jpeg':
      return (extension === 'jpg' || extension === 'jpeg') &&
        head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case 'image/webp':
      return extension === 'webp' &&
        head.slice(0, 4).join(',') === '82,73,70,70' &&
        String.fromCharCode(...head.slice(8, 12)) === 'WEBP';
    case 'application/pdf':
      return extension === 'pdf' &&
        String.fromCharCode(...head.slice(0, 5)) === '%PDF-';
    default:
      return false;
  }
}
