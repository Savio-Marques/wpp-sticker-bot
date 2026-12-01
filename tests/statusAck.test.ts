import { EventEmitter } from 'node:events';
import type { BinaryNode } from '@whiskeysockets/baileys';
import { describe, expect, it, vi } from 'vitest';
import { registerStatusAckHandler } from '../src/whatsapp/client.js';

describe('registerStatusAckHandler', () => {
  it('acks incoming CB:status stanzas so WhatsApp does not freeze the session', async () => {
    const ws = new EventEmitter();
    const sendMessageAck = vi.fn().mockResolvedValue(undefined);
    const logger = { debug: vi.fn(), warn: vi.fn() };

    registerStatusAckHandler({ ws, sendMessageAck }, logger);

    const statusNode: BinaryNode = {
      tag: 'status',
      attrs: { id: 'STATUS-123', from: '5511999999999@s.whatsapp.net', type: 'media' },
    };

    ws.emit('CB:status', statusNode);
    await new Promise((resolve) => setImmediate(resolve));

    expect(sendMessageAck).toHaveBeenCalledTimes(1);
    expect(sendMessageAck).toHaveBeenCalledWith(statusNode);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('logs a warning without throwing when sendMessageAck rejects', async () => {
    const ws = new EventEmitter();
    const sendMessageAck = vi.fn().mockRejectedValue(new Error('socket closed'));
    const logger = { debug: vi.fn(), warn: vi.fn() };

    registerStatusAckHandler({ ws, sendMessageAck }, logger);

    const statusNode: BinaryNode = {
      tag: 'status',
      attrs: { id: 'STATUS-ERR', from: '5511999999999@s.whatsapp.net' },
    };

    ws.emit('CB:status', statusNode);
    await new Promise((resolve) => setImmediate(resolve));

    expect(sendMessageAck).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
