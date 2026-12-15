import { demoCutTasks } from '@genai/strategy-builder';
import { z } from 'zod';

export const maxDirectorBodyBytes = 24 * 1024 * 1024;
export const maxDirectorImages = 60;
export const maxDirectorImageBytes = 512 * 1024;

const base64 = /^[A-Za-z0-9+/]+={0,2}$/;

const decodedBytes = (data: string) => Math.floor((data.length * 3) / 4);

export const directorRequest = z
  .strictObject({
    task: z.enum(demoCutTasks),
    parts: z
      .array(
        z.discriminatedUnion('type', [
          z.strictObject({ type: z.literal('text'), text: z.string().max(400_000) }),
          z.strictObject({
            type: z.literal('image'),
            mediaType: z.literal('image/jpeg'),
            data: z
              .string()
              .min(4)
              .regex(base64, 'base64 without line breaks')
              .refine((d) => decodedBytes(d) <= maxDirectorImageBytes, {
                message: `an image is at most ${maxDirectorImageBytes} bytes`,
              }),
          }),
        ]),
      )
      .min(1)
      .max(400),
    spentUsd: z.number().min(0).max(1000).optional(),
  })
  .refine((r) => r.parts.filter((p) => p.type === 'image').length <= maxDirectorImages, {
    message: `at most ${maxDirectorImages} images`,
    path: ['parts'],
  });

export type DirectorRequest = z.infer<typeof directorRequest>;
