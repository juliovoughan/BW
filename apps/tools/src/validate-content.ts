import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { contentPack, contentPackSchema, generateTextTemplates, validateContent } from '@blackwater/content';

const args = process.argv.slice(2);
function argument(name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a path.`);
  return value;
}

try {
  const file = argument('--file');
  const input: unknown = file ? JSON.parse(await readFile(resolve(file), 'utf8')) : contentPack;
  const issues = validateContent(input);
  for (const issue of issues) console.log(`${issue.severity.toUpperCase()} ${issue.code} ${issue.path}: ${issue.message}`);
  const templatePath = argument('--templates');
  if (templatePath) {
    const parsed = contentPackSchema.safeParse(input);
    if (!parsed.success) throw new Error('Cannot generate templates until the content structure is valid.');
    const templates = generateTextTemplates(parsed.data);
    await writeFile(resolve(templatePath), `${JSON.stringify(templates, null, 2)}\n`, { flag: 'wx' });
    console.log(`Wrote ${templates.length} author templates to ${resolve(templatePath)}.`);
  }
  const errors = issues.filter(issue => issue.severity === 'error').length;
  console.log(`Narrative coverage: ${errors} errors, ${issues.length - errors} warnings.`);
  if (errors > 0) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
