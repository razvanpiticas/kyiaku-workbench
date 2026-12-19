import { z } from "zod"

export const productIdSchema = z.string().regex(/^[a-z]+$/)

export const productSchema = z.strictObject({
  id: productIdSchema,
  label: z.string().min(1),
})
export type Product = z.infer<typeof productSchema>
