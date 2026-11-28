/** Type-level helpers that turn a nested catalog into a union of valid dotted keys. */

type Plural = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

/** `foo_one` / `foo_other` collapse to `foo`; callers pass `{ count }` to pick the variant. */
type StripPlural<K extends string> = K extends `${infer B}_${Plural}` ? B : K;

type Join<P extends string, K extends string> = P extends '' ? K : `${P}.${K}`;

type Paths<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? StripPlural<Join<P, K>> : Paths<T[K], Join<P, K>>;
}[keyof T & string];

/** Every key accepted by `t()` for a catalog shaped like `{ ns: { ...nested strings } }`. */
export type MessageKey<T> = Paths<T>;
