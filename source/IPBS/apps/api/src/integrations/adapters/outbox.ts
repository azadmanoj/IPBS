/** Bounded in-memory capture used by console/mock adapters (inspectable by tests and local debugging). */
export class Outbox<T> extends Array<T> {
  static readonly LIMIT = 500;

  record(item: T): void {
    this.push(item);
    if (this.length > Outbox.LIMIT) this.splice(0, this.length - Outbox.LIMIT);
  }

  clear(): void {
    this.length = 0;
  }
}
