/**
 * Small deterministic lookup locator. It is not an integrity proof. Prepared
 * values retain their exact input string and must compare it before reuse, so a
 * collision can cause a cache miss but can never authorize a different result.
 */
export function causalLocator(input: string): string {
  let a = 2166136261, b = 2246822519;
  for (let index = 0; index < input.length; index++) {
    const character = input.charCodeAt(index);
    a = Math.imul(a ^ character, 16777619);
    b = Math.imul(b ^ character, 3266489917); b = (b << 13) | (b >>> 19);
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}:${input.length}`;
}
