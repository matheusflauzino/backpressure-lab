import { nowMs } from '../clock';
export interface QueueItem {
  orderId: string;
  enqueuedAt: number;
}

/** Unbounded FIFO (array + head index, so shift() is O(1)). */
export class PaymentQueue {
  private items: QueueItem[] = [];
  private head = 0;

  constructor(private now: () => number = nowMs) {}

  push(orderId: string): void {
    this.items.push({ orderId, enqueuedAt: this.now() });
  }

  shift(): QueueItem | undefined {
    if (this.head >= this.items.length) return undefined;
    const item = this.items[this.head++];
    if (this.head > 1024 && this.head * 2 > this.items.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
    return item;
  }

  get length(): number {
    return this.items.length - this.head;
  }

  /** Age in ms of the oldest waiting message (0 when empty). */
  oldestAgeMs(): number {
    const first = this.items[this.head];
    return first ? this.now() - first.enqueuedAt : 0;
  }

  clear(): void {
    this.items = [];
    this.head = 0;
  }
}
