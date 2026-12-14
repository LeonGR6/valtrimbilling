import { z } from 'zod'
import { normalizePhoneNumber } from '../../../utils/phoneNumbers.js'

// Every technician works the general Customer Service workday: the workday per
// technician was retired (decision D7, 30 Nov 2026).
export const technicianSchema = z.object({
  name: z.string().trim().min(1, 'Enter the technician’s name.').max(100),
  email: z.string().trim().max(160)
    .refine((value) => value === '' || z.string().email().safeParse(value).success,
      'Enter a valid email address.')
    .transform((value) => value.toLowerCase()),
  phone: z.string().trim().max(30).default(''),
  phoneCountry: z.enum(['US', 'MX']).default('US'),
}).superRefine((value, context) => {
  if (value.phone && !normalizePhoneNumber(value.phone, value.phoneCountry)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['phone'],
      message: 'Enter a 10-digit U.S. or Mexico phone number.',
    })
  }
}).transform(({ phoneCountry, ...value }) => ({
  ...value,
  phone: normalizePhoneNumber(value.phone, phoneCountry),
}))
