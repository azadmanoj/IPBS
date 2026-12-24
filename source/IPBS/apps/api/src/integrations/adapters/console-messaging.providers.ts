import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { HealthResult, IntegrationType } from '../integration.types';
import { EmailProvider, MessageResult, SmsProvider, WhatsAppProvider } from './interfaces';
import { Outbox } from './outbox';

const ok = async (): Promise<HealthResult> => ({ ok: true, status: 'OK', message: 'Console adapter – messages are logged, not delivered.' });
const messageId = (prefix: string): MessageResult => ({ accepted: true, providerMessageId: `${prefix}_${randomBytes(6).toString('hex')}` });

export interface SmsRecord { to: string; body: string; ownerId?: string | null; at: Date }
export interface EmailRecord { to: string; subject: string; text: string; html?: string; ownerId?: string | null; at: Date }
export interface WhatsAppRecord { to: string; body: string; templateCode?: string; ownerId?: string | null; at: Date }

@Injectable()
export class ConsoleSmsProvider implements SmsProvider {
  readonly type = IntegrationType.SMS;
  readonly key = 'console';
  readonly label = 'Console (logs only)';
  readonly outbox = new Outbox<SmsRecord>();
  private readonly logger = new Logger('SmsConsole');

  requiredEnv() { return []; }
  healthCheck = ok;

  async send(msg: Parameters<SmsProvider['send']>[0]) {
    this.outbox.record({ to: msg.to, body: msg.body, ownerId: msg.ownerId, at: new Date() });
    this.logger.log(`[sms] to=${msg.to} body="${msg.body}"`);
    return messageId('sms');
  }
}

@Injectable()
export class ConsoleEmailProvider implements EmailProvider {
  readonly type = IntegrationType.EMAIL;
  readonly key = 'console';
  readonly label = 'Console (logs only)';
  readonly outbox = new Outbox<EmailRecord>();
  private readonly logger = new Logger('EmailConsole');

  requiredEnv() { return []; }
  healthCheck = ok;

  async send(msg: Parameters<EmailProvider['send']>[0]) {
    this.outbox.record({ to: msg.to, subject: msg.subject, text: msg.text, html: msg.html, ownerId: msg.ownerId, at: new Date() });
    this.logger.log(`[email] to=${msg.to} subject="${msg.subject}" body="${msg.text}"`);
    return messageId('mail');
  }
}

@Injectable()
export class MockWhatsAppProvider implements WhatsAppProvider {
  readonly type = IntegrationType.WHATSAPP;
  readonly key = 'mock';
  readonly label = 'Mock WhatsApp (logs only)';
  readonly outbox = new Outbox<WhatsAppRecord>();
  private readonly logger = new Logger('WhatsAppMock');

  requiredEnv() { return []; }
  healthCheck = ok;

  async send(msg: Parameters<WhatsAppProvider['send']>[0]) {
    this.outbox.record({ to: msg.to, body: msg.body, templateCode: msg.templateCode, ownerId: msg.ownerId, at: new Date() });
    this.logger.log(`[whatsapp] to=${msg.to} body="${msg.body}"`);
    return messageId('wa');
  }
}
