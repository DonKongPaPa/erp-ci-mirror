import { resolveAssetUrl } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState, type ChangeEvent, type ReactElement } from 'react';

import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#components/ui/table';

import type { OperationImportResult } from '../client.js';

/**
 * RS-MFG-004 的「导入工序」对话框：下载模板、选一份 UTF-8 CSV、交给服务端按编码
 * upsert。行级问题在对话框里逐行列出，合法行已经写入。
 */
export function OperationsImportDialog({
  busy,
  error,
  result,
  onClose,
  onConfirm,
}: {
  readonly busy: boolean;
  readonly error?: string;
  readonly result?: OperationImportResult;
  readonly onClose: () => void;
  readonly onConfirm: (csv: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const id = useId();
  const [fileName, setFileName] = useState('');
  const [csv, setCsv] = useState('');
  const [readError, setReadError] = useState<string>();

  const choose = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    setReadError(undefined);
    if (file === undefined) {
      setFileName('');
      setCsv('');
      return;
    }
    setFileName(file.name);
    try {
      setCsv(await file.text());
    } catch {
      setReadError(t('mesSettings.import.readFailed'));
      setCsv('');
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (csv !== '') onConfirm(csv);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('mesSettings.import.title')}</DialogTitle>
            <DialogDescription>
              {t('mesSettings.import.description')}
            </DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-3'>
            <a
              href={resolveAssetUrl('/import-samples/operations.csv')}
              download='operations.csv'
              className='text-sm text-primary underline'
            >
              {t('mesSettings.import.downloadTemplate')}
            </a>
            <label className='flex flex-col gap-1.5' htmlFor={`${id}-file`}>
              <span className='text-sm font-medium'>
                {t('mesSettings.import.fileLabel')}
              </span>
              <Input
                id={`${id}-file`}
                type='file'
                accept='.csv,text/csv'
                disabled={busy}
                onChange={(event) => void choose(event)}
              />
            </label>
            {fileName !== '' ? (
              <p className='text-sm text-muted-foreground'>{fileName}</p>
            ) : null}
            {readError ? (
              <p role='alert' className='text-sm text-destructive'>
                {readError}
              </p>
            ) : null}
            {result ? (
              <div className='flex flex-col gap-2'>
                <p role='status' className='text-sm'>
                  {t('mesSettings.import.result', {
                    created: result.created,
                    updated: result.updated,
                    issues: result.issues.length,
                  })}
                </p>
                {result.issues.length > 0 ? (
                  <div className='overflow-x-auto rounded-lg border border-border'>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t('mesSettings.import.row')}</TableHead>
                          <TableHead>{t('mesSettings.import.field')}</TableHead>
                          <TableHead>{t('mesSettings.import.message')}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {result.issues.map((issue) => (
                          <TableRow key={`${issue.row}-${issue.field}`}>
                            <TableCell className='tabular-nums'>{issue.row}</TableCell>
                            <TableCell>{issue.field}</TableCell>
                            <TableCell>{issue.message}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : null}
              </div>
            ) : null}
            {error ? (
              <p role='alert' className='text-sm text-destructive'>
                {error}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={busy} onClick={onClose}>
              {t('actions.close')}
            </Button>
            <Button type='submit' disabled={busy || csv === ''}>
              {t('mesSettings.import.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
