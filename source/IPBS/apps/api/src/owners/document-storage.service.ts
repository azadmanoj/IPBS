import { randomBytes } from 'node:crypto';
import { createReadStream, ReadStream } from 'node:fs';
import { access, mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UploadPolicyService } from '../common/uploads/upload-policy';
import { Env } from '../config/env';

/** Private on-disk storage for uploaded documents. Files get random names; paths never leave the server. */
@Injectable()
export class DocumentStorageService {
  private readonly root: string;

  constructor(
    config: ConfigService<Env, true>,
    private readonly policy: UploadPolicyService,
  ) {
    this.root = resolve(config.get('STORAGE_DIR', { infer: true }));
  }

  /** Validates type/size/signature and writes the file; returns the relative storage path. */
  async save(folder: string, file: { buffer: Buffer; mimetype: string; size: number }): Promise<{ storagePath: string; mimeType: string }> {
    const detected = await this.policy.validate(file); // size/type limits come from configuration
    const storagePath = join(folder, `${randomBytes(24).toString('hex')}.${detected.ext}`);
    const abs = this.absolute(storagePath);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, file.buffer, { mode: 0o600 });
    return { storagePath, mimeType: detected.mime };
  }

  open(storagePath: string): ReadStream {
    return createReadStream(this.absolute(storagePath));
  }

  async exists(storagePath: string): Promise<boolean> {
    return access(this.absolute(storagePath)).then(() => true, () => false);
  }

  async remove(storagePath: string): Promise<void> {
    await unlink(this.absolute(storagePath)).catch(() => undefined);
  }

  private absolute(storagePath: string): string {
    const abs = resolve(this.root, storagePath);
    if (!abs.startsWith(this.root + sep)) throw new NotFoundException('File not found');
    return abs;
  }
}
