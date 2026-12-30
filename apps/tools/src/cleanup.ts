/**
 * Runs `body` and then every release it registered, newest first, whether it returned or threw. A release that fails does
 * not stop the rest. The body's error wins; release errors are then only reported.
 */
export async function withCleanup<T>(body: (defer: (release: () => unknown) => void) => Promise<T>,
  report: (error: unknown) => void = error => console.error('Cleanup failed:', error)): Promise<T> {
  const releases: (() => unknown)[] = [], errors: unknown[] = [];
  const release = async () => {
    for (let next = releases.pop(); next; next = releases.pop()) {
      try { await next(); } catch (error) { errors.push(error); }
    }
  };
  let result: T;
  try { result = await body(next => { releases.push(next); }); }
  catch (error) { await release(); errors.forEach(report); throw error; }
  await release();
  if (errors.length) throw new AggregateError(errors, 'Cleanup failed');
  return result;
}
