import { describe, expect, it } from 'vitest';
import { RelayRoomCore, type RelaySocketLike } from '../relay-room.js';

class MockSocket implements RelaySocketLike {
  readonly sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
  }
}

describe('@ollalink/relay zero-knowledge RelayRoomCore', () => {
  it('forwards opaque E2EE ciphertext between mobile and bridge without inspecting content', () => {
    const room = new RelayRoomCore();
    const bridge = new MockSocket();
    const mobile = new MockSocket();

    expect(room.attachBridge(bridge, 'bridge-secret-token-123456')).toEqual({ ok: true });
    expect(room.attachMobile('mob-1', mobile)).toBe(true);
    expect(JSON.parse(bridge.sent[0]!)).toEqual({ relay: 'open', clientId: 'mob-1' });

    const opaqueCipher = '{"v":1,"mode":"e2ee-v1","sid":"s1","dir":"c2b","seq":1,"ct":"AAAA..."}';
    room.handleMobileMessage('mob-1', opaqueCipher);
    expect(JSON.parse(bridge.sent[1]!)).toEqual({
      relay: 'msg',
      clientId: 'mob-1',
      payload: opaqueCipher,
    });

    const bridgeReply = '{"v":1,"mode":"e2ee-v1","sid":"s1","dir":"b2c","seq":1,"ct":"BBBB..."}';
    room.handleBridgeMessage(
      JSON.stringify({ relay: 'msg', clientId: 'mob-1', payload: bridgeReply }),
    );
    expect(mobile.sent).toEqual([bridgeReply]);
  });

  it('rejects mobile connection cleanly when bridge is offline and notifies bridge on mobile disconnect', () => {
    const room = new RelayRoomCore();
    const mobileOffline = new MockSocket();
    expect(room.attachMobile('mob-offline', mobileOffline)).toBe(false);
    expect(mobileOffline.closed?.code).toBe(4404);

    const bridge = new MockSocket();
    const mobile = new MockSocket();
    room.attachBridge(bridge, 'bridge-secret-token-123456');
    room.attachMobile('mob-2', mobile);
    room.detachMobile('mob-2');
    expect(JSON.parse(bridge.sent[1]!)).toEqual({ relay: 'close', clientId: 'mob-2' });
  });

  it('registers, resolves, and expires remote pairing short codes', () => {
    const room = new RelayRoomCore();
    const t0 = 1_700_000_000_000;
    room.registerPairCode('OLK-8492-3175', 'room-abc123456789', 60, t0);
    expect(room.resolvePairCode('olk-8492-3175', t0 + 10_000)).toBe('room-abc123456789');
    expect(room.resolvePairCode('OLK-8492-3175', t0 + 61_000)).toBeNull();
  });
});
