import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../config/env';

const PREFIX = 'v1';

/** AES-256-GCM encryption of sensitive values at rest. Format: `v1:<iv>:<tag>:<ciphertext>` (base64). */
@Injectable()
export class DataCryptoService {
  private readonly key: Buffer;

  constructor(config: ConfigService<Env, true>) {
    const explicit = config.get('DATA_ENCRYPTION_KEY', { infer: true });
    const nodeEnv = config.get('NODE_ENV', { infer: true });
    if (explicit) {
      this.key = Buffer.from(hkdfSync('sha256', explicit, 'ipbs-data-encryption', 'aes-256-gcm', 32));
    } else if (nodeEnv !== 'production') {
      this.key = Buffer.from(hkdfSync('sha256', config.get('JWT_ACCESS_SECRET', { infer: true }), 'ipbs-data-encryption', 'aes-256-gcm', 32));
    } else {
      throw new InternalServerErrorException('DATA_ENCRYPTION_KEY is required in production');
    }
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [PREFIX, iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
  }

  decrypt(payload: string): string {
    const [version, iv, tag, data] = payload.split(':');
    if (version !== PREFIX || !iv || !tag || !data) throw new InternalServerErrorException('Unreadable encrypted value');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  }
}
