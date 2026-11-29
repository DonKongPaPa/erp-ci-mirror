/**
 * R-092：浏览器原生 BarcodeDetector 的最小本地类型声明。
 * 浏览器支持不稳定（iOS Safari 多个版本没有），代码必须先能力探测；
 * 这里只声明摄像头解码 `qr_code` 需要的那一个方法，不引入任何 @types 包。
 */
interface DetectedCode {
  readonly rawValue: string;
}

interface NativeBarcodeDetector {
  detect(source: HTMLVideoElement): Promise<readonly DetectedCode[]>;
}

interface NativeBarcodeDetectorConstructor {
  new (options: { readonly formats: readonly string[] }): NativeBarcodeDetector;
  getSupportedFormats?(): Promise<readonly string[]>;
}
