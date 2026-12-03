export interface BrotliPayload {
  body: Buffer;
  raw: Buffer;
  contentType: string;
  contentEncoding: 'br';
}

export function isBrotliEligible(key: string): boolean;
export function isGzipBytes(bytes: Uint8Array): boolean;
export function prepareBrotliPayload(
  key: string,
  diskBytes: Buffer,
  fallbackContentType: string,
  quality?: number,
): BrotliPayload | null;
