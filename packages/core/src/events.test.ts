import { describe, expect, it } from 'vitest';
import { EventBus } from './events';

describe('typed event bus', () => {
  it('dispatches nested events FIFO and supports unsubscription', () => {
    const bus = new EventBus<{ first: number; second: number }>(), order: string[] = [];
    bus.on('first', value => { order.push(`a${value}`); bus.emit('second', value); });
    const unsubscribe = bus.on('first', value => order.push(`b${value}`));
    bus.on('second', value => order.push(`c${value}`));
    bus.emit('first', 1); unsubscribe(); bus.emit('first', 2);
    expect(order).toEqual(['a1', 'b1', 'c1', 'a2', 'c2']);
  });
  it('isolates listener failures and prevents same-event runaway recursion', () => {
    const bus = new EventBus<{ event: number }>(); let observed = 0;
    bus.on('event', () => { throw new Error('Broken UI'); });
    bus.on('event', value => { observed++; bus.emit('event', value + 1); });
    bus.emit('event', 0);
    expect(observed).toBe(10000);
    expect(bus.errors.at(-1)?.message).toContain('runaway');
    expect(bus.errors.length).toBeLessThanOrEqual(100);
  });
});
