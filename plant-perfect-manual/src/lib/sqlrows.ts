/**
 * The rows a command run on the database hands back. The two database
 * drivers hand them back in different shapes (a list; an object with
 * `rows`), and this reads both.
 */
export function rowsOf<T>(result: unknown): T[] {
  return (Array.isArray(result) ? result : ((result as { rows?: T[] } | null)?.rows ?? [])) as T[];
}
