/**
 * Lightweight, zero-dependency, deterministic Property-Based Testing (PBT) harness
 * with seeded PRNG (Mulberry32) and automatic counterexample shrinking.
 *
 * Replay any failure with `PBT_SEED=<seed>` and adjust intensity with `PBT_RUNS=<n>`.
 */

export interface Rng {
  next(): number; // [0, 1)
  int(min: number, max: number): number;
  bool(probability?: number): boolean;
  pick<T>(items: readonly T[]): T;
}

export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(min: number, max: number): number {
      if (max <= min) return min;
      return min + Math.floor(next() * (max - min + 1));
    },
    bool(probability = 0.5): boolean {
      return next() < probability;
    },
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(next() * items.length)];
    },
  };
}

export interface Arbitrary<T> {
  generate(rng: Rng): T;
  shrink?(value: T): Iterable<T>;
}

export function constant<T>(value: T): Arbitrary<T> {
  return { generate: () => value };
}

export function constantFrom<T>(...values: readonly T[]): Arbitrary<T> {
  return {
    generate: rng => rng.pick(values),
    *shrink(value) {
      if (values.length && value !== values[0]) yield values[0];
    },
  };
}

export function boolean(): Arbitrary<boolean> {
  return {
    generate: rng => rng.bool(),
    *shrink(value) { if (value) yield false; },
  };
}

export function integer(min: number, max: number): Arbitrary<number> {
  return {
    generate: rng => rng.int(min, max),
    *shrink(value) {
      const target = min <= 0 && max >= 0 ? 0 : min;
      if (value === target) return;
      yield target;
      let cur = value;
      for (let i = 0; i < 12; i++) {
        const mid = Math.trunc((cur + target) / 2);
        if (mid === cur || mid === target) break;
        yield mid;
        cur = mid;
      }
    },
  };
}

export function float(min: number, max: number): Arbitrary<number> {
  return {
    generate: rng => min + rng.next() * (max - min),
    *shrink(value) {
      const target = min <= 0 && max >= 0 ? 0 : min;
      if (Math.abs(value - target) < 1e-9) return;
      yield target;
      const rounded = Math.round(value);
      if (rounded >= min && rounded <= max && rounded !== value) yield rounded;
    },
  };
}

export function oneOf<T>(...arbs: readonly Arbitrary<T>[]): Arbitrary<T> {
  return {
    generate: rng => rng.pick(arbs).generate(rng),
  };
}

export function map<A, B>(arb: Arbitrary<A>, fn: (value: A) => B): Arbitrary<B> {
  return { generate: rng => fn(arb.generate(rng)) };
}

export function option<T>(arb: Arbitrary<T>, nilProb = 0.25): Arbitrary<T | undefined> {
  return {
    generate: rng => (rng.bool(nilProb) ? undefined : arb.generate(rng)),
    *shrink(value) {
      if (value === undefined) return;
      yield undefined;
      if (arb.shrink) yield* arb.shrink(value);
    },
  };
}

export function array<T>(item: Arbitrary<T>, minLength = 0, maxLength = 12): Arbitrary<T[]> {
  return {
    generate(rng) {
      const len = rng.int(minLength, maxLength);
      const out: T[] = new Array(len);
      for (let i = 0; i < len; i++) out[i] = item.generate(rng);
      return out;
    },
    *shrink(value) {
      if (value.length > minLength) {
        if (minLength === 0) yield [];
        const half = Math.max(minLength, Math.floor(value.length / 2));
        if (half < value.length) {
          yield value.slice(0, half);
          yield value.slice(value.length - half);
        }
        for (let i = 0; i < Math.min(value.length, 8); i++) {
          yield [...value.slice(0, i), ...value.slice(i + 1)];
        }
      }
      if (item.shrink) {
        for (let i = 0; i < Math.min(value.length, 6); i++) {
          for (const shrunk of item.shrink(value[i])) {
            const copy = value.slice();
            copy[i] = shrunk;
            yield copy;
            break;
          }
        }
      }
    },
  };
}

export function stringFrom(alphabet: readonly string[], minLength = 0, maxLength = 32): Arbitrary<string> {
  return {
    generate(rng) {
      const len = rng.int(minLength, maxLength);
      let out = '';
      for (let i = 0; i < len; i++) out += rng.pick(alphabet);
      return out;
    },
    *shrink(value) {
      if (value.length <= minLength) return;
      if (minLength === 0) yield '';
      const half = Math.max(minLength, Math.floor(value.length / 2));
      if (half < value.length) yield value.slice(0, half);
      if (value.length - 1 >= minLength) yield value.slice(0, -1);
      if (value.length - 1 >= minLength) yield value.slice(1);
    },
  };
}

export function record<T extends object>(shape: { [K in keyof T]: Arbitrary<T[K]> }): Arbitrary<T> {
  const keys = Object.keys(shape) as (keyof T)[];
  return {
    generate(rng) {
      const out = {} as T;
      for (const k of keys) out[k] = shape[k].generate(rng);
      return out;
    },
    *shrink(value) {
      for (const k of keys) {
        const shrinker = shape[k].shrink;
        if (!shrinker) continue;
        for (const shrunk of shrinker(value[k])) {
          yield { ...value, [k]: shrunk };
          break;
        }
      }
    },
  };
}

export function tuple<T extends readonly unknown[]>(...arbs: { [K in keyof T]: Arbitrary<T[K]> }): Arbitrary<T> {
  return {
    generate(rng) {
      return arbs.map(a => a.generate(rng)) as unknown as T;
    },
    *shrink(value) {
      for (let i = 0; i < arbs.length; i++) {
        const shrinker = arbs[i].shrink;
        if (!shrinker) continue;
        for (const shrunk of shrinker(value[i])) {
          const copy = [...value] as unknown[];
          copy[i] = shrunk;
          yield copy as unknown as T;
          break;
        }
      }
    },
  };
}

export interface PropertyOptions {
  runs?: number;
  seed?: number;
  maxShrinkSteps?: number;
}

const DEFAULT_RUNS = Number(process.env.PBT_RUNS || 80);
const DEFAULT_SEED = process.env.PBT_SEED ? Number(process.env.PBT_SEED) : 0x20261208;

export function assertProperty<T>(arb: Arbitrary<T>, predicate: (value: T) => void | boolean, options: PropertyOptions = {}): void {
  const runs = options.runs ?? DEFAULT_RUNS;
  const seed = options.seed ?? DEFAULT_SEED;
  const maxShrink = options.maxShrinkSteps ?? 40;
  const rng = createRng(seed);
  const runOnce = (value: T): unknown => {
    try {
      const res = predicate(value);
      if (res === false) return new Error('Property returned false');
      return undefined;
    } catch (error) {
      return error;
    }
  };
  for (let i = 0; i < runs; i++) {
    let value = arb.generate(rng);
    let failure = runOnce(value);
    if (failure !== undefined) {
      let shrinks = 0;
      if (arb.shrink) {
        let improved = true;
        while (improved && shrinks < maxShrink) {
          improved = false;
          for (const candidate of arb.shrink(value)) {
            const candidateFailure = runOnce(candidate);
            if (candidateFailure !== undefined) {
              value = candidate;
              failure = candidateFailure;
              shrinks++;
              improved = true;
              break;
            }
          }
        }
      }
      const message = failure instanceof Error ? failure.message : String(failure);
      throw new Error(`Property failed on run ${i + 1}/${runs} (seed=${seed}, shrinks=${shrinks})\nCounterexample: ${JSON.stringify(value)}\nReason: ${message}`);
    }
  }
}

export async function assertAsyncProperty<T>(arb: Arbitrary<T>, predicate: (value: T) => Promise<void | boolean>, options: PropertyOptions = {}): Promise<void> {
  const runs = options.runs ?? Math.min(DEFAULT_RUNS, 25);
  const seed = options.seed ?? DEFAULT_SEED;
  const maxShrink = options.maxShrinkSteps ?? 20;
  const rng = createRng(seed);
  const runOnce = async (value: T): Promise<unknown> => {
    try {
      const res = await predicate(value);
      if (res === false) return new Error('Async property returned false');
      return undefined;
    } catch (error) {
      return error;
    }
  };
  for (let i = 0; i < runs; i++) {
    let value = arb.generate(rng);
    let failure = await runOnce(value);
    if (failure !== undefined) {
      let shrinks = 0;
      if (arb.shrink) {
        let improved = true;
        while (improved && shrinks < maxShrink) {
          improved = false;
          for (const candidate of arb.shrink(value)) {
            const candidateFailure = await runOnce(candidate);
            if (candidateFailure !== undefined) {
              value = candidate;
              failure = candidateFailure;
              shrinks++;
              improved = true;
              break;
            }
          }
        }
      }
      const message = failure instanceof Error ? failure.message : String(failure);
      throw new Error(`Async property failed on run ${i + 1}/${runs} (seed=${seed}, shrinks=${shrinks})\nCounterexample: ${JSON.stringify(value)}\nReason: ${message}`);
    }
  }
}
