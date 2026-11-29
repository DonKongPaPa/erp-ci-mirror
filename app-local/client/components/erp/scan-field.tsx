import { useTranslation } from '@nocobase/i18n/client';
import { Camera } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from 'react';

import { ActionGlyph } from '#components/action-glyph';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';

type DetectorCtor = NativeBarcodeDetectorConstructor;
type WithDetector = typeof globalThis & { BarcodeDetector?: DetectorCtor };

function detectorOf(): DetectorCtor | undefined {
  const candidate = (globalThis as WithDetector).BarcodeDetector;
  return typeof candidate === 'function' ? candidate : undefined;
}

/**
 * R-092 扫码/手输共用的输入控件：手输框一直在；只有浏览器探测到 `qr_code`
 * 解码能力才露出摄像头按钮。拒绝授权、没有设备、探测失败都收起按钮回落手输，
 * 不报错、不白屏（设计不变量 6）。页面离开时停掉全部轨道。
 */
export function ScanField({
  label,
  placeholder,
  actionLabel,
  onCode,
  disabled = false,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly actionLabel: string;
  readonly onCode: (code: string) => void;
  readonly disabled?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const [canScan, setCanScan] = useState(false);
  const [scanning, setScanning] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const onCodeRef = useRef(onCode);
  useEffect(() => {
    onCodeRef.current = onCode;
  }, [onCode]);

  const stop = useCallback(() => {
    if (timerRef.current !== undefined) {
      window.clearInterval(timerRef.current);
      timerRef.current = undefined;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setScanning(false);
  }, []);

  useEffect(() => {
    let alive = true;
    const ctor = detectorOf();
    if (ctor === undefined) return;
    void Promise.resolve(ctor.getSupportedFormats?.())
      .then((formats) => {
        if (alive) setCanScan(formats === undefined || formats.includes('qr_code'));
      })
      .catch(() => {
        if (alive) setCanScan(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(
    () => () => {
      if (timerRef.current !== undefined) window.clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    },
    [],
  );

  const submit = (raw: string): void => {
    const code = raw.trim();
    if (code === '') return;
    onCodeRef.current(code);
    setValue('');
  };

  const start = async (): Promise<void> => {
    const ctor = detectorOf();
    const media = navigator.mediaDevices;
    if (ctor === undefined || media?.getUserMedia === undefined) {
      setCanScan(false);
      return;
    }
    try {
      const stream = await media.getUserMedia({ video: { facingMode: 'environment' } });
      streamRef.current = stream;
      if (videoRef.current !== null) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      const detector = new ctor({ formats: ['qr_code'] });
      setScanning(true);
      timerRef.current = window.setInterval(() => {
        const video = videoRef.current;
        if (video === null || streamRef.current === null) return;
        void detector
          .detect(video)
          .then((codes) => {
            const code = codes[0]?.rawValue;
            if (code) {
              submit(code);
              stop();
            }
          })
          .catch(() => stop());
      }, 500);
    } catch {
      // 拒绝授权、没有设备、浏览器解码失败：一律回落手输，不改上层数据。
      stop();
      setCanScan(false);
    }
  };

  return (
    <div className='flex flex-col gap-2'>
      <div className='flex flex-wrap items-end gap-2'>
        <Input
          aria-label={label}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          className='min-w-48 flex-1'
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submit(value);
            }
          }}
        />
        <Button
          type='button'
          variant='outline'
          disabled={disabled || value.trim() === ''}
          onClick={() => submit(value)}
        >
          <ActionGlyph action='submit' />
          {actionLabel}
        </Button>
        {canScan ? (
          <Button
            type='button'
            variant='outline'
            disabled={disabled}
            onClick={() => {
              if (scanning) stop();
              else void start();
            }}
          >
            <Camera data-icon='inline-start' aria-hidden='true' />
            {t(scanning ? 'productUnits.scan.stopCamera' : 'productUnits.scan.camera')}
          </Button>
        ) : null}
      </div>
      {canScan ? (
        <video
          ref={videoRef}
          muted
          playsInline
          autoPlay
          aria-hidden='true'
          hidden={!scanning}
          className='w-full rounded-lg border border-border'
        />
      ) : null}
    </div>
  );
}
