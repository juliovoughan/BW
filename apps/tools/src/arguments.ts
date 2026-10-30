export function argumentsMap(argv = process.argv.slice(2)): Map<string, string> {
  const parsed = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i]!;
    if (!name.startsWith('--')) throw new Error(`Expected --option, received ${name}`);
    const next = argv[i + 1];
    parsed.set(name.slice(2), next && !next.startsWith('--') ? argv[++i]! : 'true');
  }
  return parsed;
}

export function integerArgument(args: Map<string, string>, name: string, fallback: number): number {
  const value = args.get(name);
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error(`--${name} must be a nonnegative integer.`);
  return number;
}
