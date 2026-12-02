import { nowMs } from '../clock';
export type OrderStatus = 'PENDING_PAYMENT' | 'PAID' | 'PAYMENT_FAILED';

export interface OrderItem {
  id: string;
  qty: number;
}

export interface Order {
  id: string;
  customerId: string;
  storeId: string;
  items: OrderItem[];
  couponId?: string;
  status: OrderStatus;
  createdAt: number;
  paidAt?: number;
}

export class Orders {
  private byId = new Map<string, Order>();
  private seq = 0;

  constructor(private now: () => number = nowMs) {}

  create(input: Omit<Order, 'id' | 'status' | 'createdAt' | 'paidAt'>): Order {
    const id = `ord_${(++this.seq).toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const order: Order = { ...input, id, status: 'PENDING_PAYMENT', createdAt: this.now() };
    this.byId.set(id, order);
    return order;
  }

  get(id: string): Order | undefined {
    return this.byId.get(id);
  }

  /** Only PENDING_PAYMENT can transition; returns the order if it did. */
  markPaid(id: string): Order | undefined {
    const o = this.byId.get(id);
    if (!o || o.status !== 'PENDING_PAYMENT') return undefined;
    o.status = 'PAID';
    o.paidAt = this.now();
    return o;
  }

  markFailed(id: string): Order | undefined {
    const o = this.byId.get(id);
    if (!o || o.status !== 'PENDING_PAYMENT') return undefined;
    o.status = 'PAYMENT_FAILED';
    return o;
  }

  get size(): number {
    return this.byId.size;
  }

  clear(): void {
    this.byId.clear();
  }
}
