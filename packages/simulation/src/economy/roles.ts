import { z } from 'zod';
import raw from './roles.json';

export const employmentRoleSchema = z.strictObject({
  id: z.string().min(1), name: z.string().min(1), skillId: z.literal('service'),
  minimumLevel: z.number().int().min(0).max(10), wageCentsPerMinute: z.number().int().positive(),
});
export const employmentRoles = z.array(employmentRoleSchema).min(1).parse(raw);
if (new Set(employmentRoles.map(role => role.id)).size !== employmentRoles.length) throw new Error('Duplicate employment role.');
export type EmploymentRole = z.infer<typeof employmentRoleSchema>;
