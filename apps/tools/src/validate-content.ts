import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { contentPack, contentPackSchema, generateTextTemplates, validateContent } from '@blackwater/content';
import { creationCatalog } from '../../../packages/simulation/src/creation';
import { economyCatalog } from '../../../packages/simulation/src/economy/catalog';
import { objectDefinitions } from '../../../packages/simulation/src/objects/catalog';
import { economicCatalog, industryCatalog, validateIndustryRecipes, developmentCatalog, personalityDefinition, skillDefinition } from '@blackwater/core';
import { employmentRoles } from '../../../packages/simulation/src/economy/roles';
import { speciesDefinitions } from '../../../packages/simulation/src/ecology';
import { freightConfiguration } from '../../../packages/simulation/src/transport';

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
  if (!file) {
    validateIndustryRecipes(Object.fromEntries(industryCatalog.recipes.map(recipe => [recipe.id, recipe])), new Set([...economyCatalog.goods, ...economicCatalog.goods, ...industryCatalog.goods].map(good => good.id)));
    console.log(`Phase06 industry catalog validated: ${industryCatalog.recipes.length} recipes and ${industryCatalog.goods.length} extra goods.`);
    console.log(`Phase05 economic catalog validated: ${economicCatalog.goods.length} extra goods and capacity/business settings.`);
    console.log(`Ecology/freight schemas validated: ${speciesDefinitions.length} species; freight configuration v${freightConfiguration.version}.`);
    const goods = new Set(economyCatalog.goods.map(good => good.id));
    const traitIds = new Set([...developmentCatalog.personalities, ...developmentCatalog.social].map(t => t.id).concat(developmentCatalog.backgrounds, developmentCatalog.milestones));
    for (const id of creationCatalog.creationTraits) if (!personalityDefinition(id)) throw new Error(`Creation extra ${id} must be a personality trait.`);
    for (const scenario of creationCatalog.scenarios) for (const id of scenario.traits) if (!traitIds.has(id)) throw new Error(`Scenario ${scenario.id}: unknown trait ${id}.`);
    for (const role of employmentRoles) if (!skillDefinition(role.skillId)) throw new Error(`Role ${role.id}: unknown skill ${role.skillId}.`);
    console.log(`Development catalogs validated: ${developmentCatalog.personalities.length} personality traits, ${developmentCatalog.social.length} social traits, ${developmentCatalog.skills.length} skills, ${employmentRoles.length} employment roles.`);
    if (new Set(objectDefinitions.map(d => d.id)).size !== objectDefinitions.length) throw new Error('Duplicate object definition ID.');
    if (new Set(economyCatalog.recipes.map(r => r.id)).size !== economyCatalog.recipes.length) throw new Error('Duplicate recipe ID.');
    for (const scenario of creationCatalog.scenarios) for (const good of Object.keys(scenario.goods)) if (!goods.has(good)) throw new Error(`Scenario ${scenario.id}: unknown good ${good}.`);
    for (const definition of objectDefinitions) for (const action of definition.actions) for (const good of Object.keys(action.goodsCost)) if (!goods.has(good)) throw new Error(`Object ${definition.id}: unknown good ${good}.`);
    console.log(`Life catalogs validated: ${creationCatalog.scenarios.length} scenarios, ${creationCatalog.challenges.filter(c => c.available).length} available challenges, ${objectDefinitions.length} object types, ${goods.size} goods.`);
  }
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
