// Per company and operation. Only share work for independently verified
// payments while it is in flight. Database locks, constraints and provider
// idempotency keys remain authoritative across processes and on retry.
export class Settlements<T> {
  private readonly pending = new Map<string, Promise<T>>();

  run(checkoutId: string, sessionId: string | null, paymentIntentId: string, settle: () => Promise<T>) {
    const key = JSON.stringify([checkoutId, sessionId, paymentIntentId]);
    const existing = this.pending.get(key);
    if (existing) return existing;
    const work = settle().finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }
}
