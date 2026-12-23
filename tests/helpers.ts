import type { StorageLike } from '../src/model/storage';

/** In-memory Storage stand-in. */
export class MemoryStorage implements StorageLike {
  data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

/** Storage whose operations throw, like Safari private mode / a full quota. */
export class ThrowingStorage implements StorageLike {
  constructor(private readonly failReads = false) {}
  getItem(): string | null {
    if (this.failReads) throw new Error('blocked');
    return null;
  }
  setItem(): void {
    throw new DOMException('Quota exceeded', 'QuotaExceededError');
  }
  removeItem(): void {
    throw new Error('blocked');
  }
}
