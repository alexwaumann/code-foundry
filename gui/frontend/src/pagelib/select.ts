/** The types of `select`: which fields of a result a read or a watch asks for. */

/** The object in a member that may be missing, null or a list of them. */
type ObjectIn<T> = T extends readonly (infer E)[] ? ObjectIn<E> : T extends object ? T : never;

/**
 * A dotted path to a field of a result, such as "title" or "checks.state". It goes through a list
 * to each element, so "authored.number" is the number of every row. One that ends at an object or
 * a list is all of it. Below the sixth name a path is not spelled out: no result is that deep,
 * but a type may contain itself.
 */
export type FieldPath<T, Depth extends 0[] = []> = Depth["length"] extends 6 ? never : PathIn<ObjectIn<T>, Depth>;
type PathIn<O, Depth extends 0[]> = O extends object ? { [K in keyof O & string]-?: K | `${K}.${FieldPath<O[K], [...Depth, 0]>}` }[keyof O & string] : never;

type First<P> = P extends `${infer K}.${string}` ? K : P;
type Below<P, K extends string> = P extends `${K}.${infer Rest}` ? Rest : never;
type Pruned<T, P extends string> = T extends readonly (infer E)[] ? Pruned<E, P>[]
  : T extends object ? { [K in keyof T as K extends First<P> ? K : never]: K extends P ? T[K] : Pruned<T[K], Below<P, K & string>> }
  : T;

/** A result with only the fields at these paths: Selected<PullRequest, "title" | "checks.state">.
 * Without a path it is all of it. */
export type Selected<T, P extends string> = [P] extends [never] ? T : Pruned<T, P>;

/** Selections of the same fields are one, in whichever order and however often a page names them. */
export const sameSelection = (select: readonly string[] | undefined) => select?.length ? JSON.stringify([...new Set(select)].sort()) : "";
