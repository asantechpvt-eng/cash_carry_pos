// Minimal declaration for the qz-tray client library (the package
// ships no TypeScript types). Only the surface lib/qz-client.ts
// uses is declared; everything is intentionally loose — the
// connector treats every call as fallible and falls back to the
// browser print path on any failure.
declare module "qz-tray" {
  export interface QzConfig {
    // Opaque — created by qz.configs.create and passed to qz.print.
    readonly __qzConfigBrand?: unique symbol;
  }
  export interface QzTray {
    websocket: {
      isActive(): boolean;
      connect(options?: Record<string, unknown>): Promise<void>;
      disconnect(): Promise<void>;
    };
    security: {
      setCertificatePromise(
        fn: (resolve: (value?: string) => void, reject: (err?: unknown) => void) => void,
      ): void;
      setSignaturePromise(
        fn: (toSign: string) => (resolve: (value?: string) => void, reject: (err?: unknown) => void) => void,
      ): void;
    };
    configs: {
      create(printer: string, options?: Record<string, unknown>): QzConfig;
    };
    print(
      config: QzConfig,
      data: { type: string; format?: string; data: string }[],
    ): Promise<void>;
  }
  const qz: QzTray;
  export default qz;
}
