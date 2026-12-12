import { UploadIcon } from 'lucide-react';
import { useRef, type ChangeEvent, type ReactElement } from 'react';

import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';

/**
 * 文件导入入口：表单明细的解析行（RS-SAL-007 / RS-PUR-017 / RS-INV-006）与列表的整单导入
 * （RS-SAL-032）共用。文件只在内存里读一次：选择后交给调用方发到对应的导入端点，
 * 不在这里猜种类或写库。模板是 `public/import-samples/` 下的静态 CSV，与端点认的列名同一份口径。
 */
export function ImportFileButton({
  importLabel,
  templateLabel,
  templateHref,
  templateFilename,
  disabled,
  onFile,
}: {
  readonly importLabel: string;
  readonly templateLabel: string;
  readonly templateHref: string;
  readonly templateFilename: string;
  readonly disabled: boolean;
  readonly onFile: (file: File) => void;
}): ReactElement {
  const inputRef = useRef<HTMLInputElement>(null);
  const choose = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    // 同一个文件改完再选一次也要触发 change。
    event.target.value = '';
    if (file !== undefined) onFile(file);
  };
  return (
    <div className='flex flex-wrap items-center gap-2'>
      <Input
        ref={inputRef}
        type='file'
        accept='.csv,text/csv'
        className='sr-only'
        onChange={choose}
      />
      <Button
        type='button'
        variant='outline'
        size='sm'
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        <UploadIcon aria-hidden='true' />
        {importLabel}
      </Button>
      <a
        href={templateHref}
        download={templateFilename}
        className='text-primary underline text-sm'
      >
        {templateLabel}
      </a>
    </div>
  );
}
