import { createHmac, timingSafeEqual } from 'node:crypto';
export const LIVE_SESSION_MS = 15 * 60_000;
export interface LiveSession {
  dotId: string;
  actorId: string;
  exp: number;
}
// Stateless, short-lived links that let one Discord member watch and steer the
// shared public computer. The key is derived so it never equals a computer credential.
export class LiveSessions {
  private key: Buffer;
  constructor(
    secret: string,
    private now: () => number = Date.now,
  ) {
    this.key = createHmac('sha256', secret)
      .update('opendots-live-session')
      .digest();
  }
  private sign(body: string) {
    return createHmac('sha256', this.key).update(body).digest('base64url');
  }
  issue(dotId: string, actorId: string, ttlMs = LIVE_SESSION_MS) {
    const body = Buffer.from(
      JSON.stringify({ dotId, actorId, exp: this.now() + ttlMs }),
    ).toString('base64url');
    return `${body}.${this.sign(body)}`;
  }
  verify(token: string): LiveSession | null {
    if (token.length > 1024) return null;
    const [body, signature, extra] = token.split('.');
    if (!body || !signature || extra !== undefined) return null;
    const expected = Buffer.from(this.sign(body));
    const supplied = Buffer.from(signature);
    if (
      expected.length !== supplied.length ||
      !timingSafeEqual(expected, supplied)
    )
      return null;
    try {
      const value: unknown = JSON.parse(
        Buffer.from(body, 'base64url').toString('utf8'),
      );
      if (
        !value ||
        typeof value !== 'object' ||
        typeof (value as LiveSession).dotId !== 'string' ||
        typeof (value as LiveSession).actorId !== 'string' ||
        typeof (value as LiveSession).exp !== 'number' ||
        (value as LiveSession).exp <= this.now()
      )
        return null;
      const { dotId, actorId, exp } = value as LiveSession;
      return { dotId, actorId, exp };
    } catch {
      return null;
    }
  }
}
