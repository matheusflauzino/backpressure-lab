/** Fake restaurant notifier. Idempotent per order. */
export class Notifier {
  private sent = new Set<string>();

  notify(orderId: string, _storeId: string): boolean {
    if (this.sent.has(orderId)) return false;
    this.sent.add(orderId);
    return true;
  }

  get count(): number {
    return this.sent.size;
  }

  clear(): void {
    this.sent.clear();
  }
}
