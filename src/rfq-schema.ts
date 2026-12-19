import { z } from "zod";

const pngDataUrlSchema = z
  .string()
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, "快照必须是 PNG data URL");

export const rfqRequestSchema = z.object({
  requestId: z.string().min(8),
  configId: z.string().min(1).optional(),
  config: z.record(z.string(), z.unknown()),
  buyer: z.object({
    email: z.string().email(),
    country: z.string().min(2),
    quantity: z.number().int().positive(),
    plugStandard: z.string().min(1),
    oemBranding: z.string().optional(),
  }),
  snapshotDataUrl: pngDataUrlSchema.optional(),
});

export type RfqRequest = z.infer<typeof rfqRequestSchema>;
