import { z } from 'zod';

// keepProgress: undo from the result screen, without restarting the rounds in progress.
export const visibilitySchema = z.object({ hidden: z.boolean(), keepProgress: z.boolean().optional() });
