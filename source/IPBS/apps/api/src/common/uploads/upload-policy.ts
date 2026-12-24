import { BadRequestException, Global, Injectable, Module, PayloadTooLargeException } from '@nestjs/common';
import { ConfigEngine } from '../../platform/config/config.engine';
import { UPLOAD_HARD_CEILING_BYTES } from './upload-limits';

export { UPLOAD_HARD_CEILING_BYTES, UPLOAD_HARD_CEILING_MB } from './upload-limits';

export interface UploadedFileLike {
  buffer: Buffer;
  size: number;
}

/** Content signatures the platform can verify. Which of these are accepted is configuration (`platform.upload_allowed_types`). */
const SIGNATURES: Array<{ ext: 'pdf' | 'jpg' | 'png'; mime: string; test: (b: Buffer) => boolean }> = [
  { ext: 'pdf', mime: 'application/pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { ext: 'jpg', mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', mime: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
];

/** MIME type for a stored file's extension (used when serving downloads). */
export const mimeForExtension = (ext: string): string => SIGNATURES.find((s) => s.ext === ext)?.mime ?? 'application/octet-stream';

const EXT_LABEL: Record<string, string> = { 'application/pdf': 'PDF', 'image/jpeg': 'JPG', 'image/png': 'PNG' };

/** Single place that decides whether an uploaded document is acceptable (used by vehicle and owner documents). */
@Injectable()
export class UploadPolicyService {
  constructor(private readonly engine: ConfigEngine) {}

  async maxBytes(): Promise<number> {
    const mb = await this.engine.get('platform.upload_max_mb');
    return Math.min(Math.floor(mb * 1024 * 1024), UPLOAD_HARD_CEILING_BYTES);
  }

  /** Validates size, content and allowed type; returns the detected type. Files are accepted by content, never by name or declared type. */
  async validate(file: UploadedFileLike): Promise<{ ext: 'pdf' | 'jpg' | 'png'; mime: string }> {
    const [limit, allowed] = await Promise.all([this.maxBytes(), this.engine.get('platform.upload_allowed_types')]);
    if (!file.buffer?.length) throw new BadRequestException({ code: 'EMPTY_FILE', message: 'The uploaded file is empty.' });
    if (file.size > limit) {
      throw new PayloadTooLargeException({ code: 'FILE_TOO_LARGE', message: `Files can be at most ${+(limit / 1024 / 1024).toFixed(1)} MB.` });
    }
    const sig = SIGNATURES.find((s) => s.test(file.buffer));
    if (!sig || !allowed.includes(sig.mime as (typeof allowed)[number])) {
      throw new BadRequestException({ code: 'UNSUPPORTED_FILE', message: `Only ${allowed.map((m) => EXT_LABEL[m] ?? m).join(', ')} files are accepted.` });
    }
    return { ext: sig.ext, mime: sig.mime };
  }
}

@Global()
@Module({ providers: [UploadPolicyService], exports: [UploadPolicyService] })
export class UploadsModule {}
