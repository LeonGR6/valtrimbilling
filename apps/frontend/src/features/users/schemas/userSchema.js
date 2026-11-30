import { z } from 'zod'
import { canHaveCustomerServiceAccess, isScopedRole } from '../data/users.js'
import { normalizePhoneNumber } from '../../../utils/phoneNumbers.js'

// One role per user. Access levels are mutually exclusive, so this is an enum
// rather than an array — see features/people for the multi-select counterpart.
export const userRoleSchema = z.enum([
  'ADMIN',
  'ACCOUNTING',
  'DRAW_INVOICE',
  'PROJECT_MANAGEMENT',
  'SCHEDULING',
  'CUSTOMER_SERVICE',
  'FIELD',
  'READ_ONLY',
])

const namePattern = /^[\p{L}\p{M}\s.'-]+$/u
export function createUserSchema(users, currentUserId) {
  return z
    .object({
      name: z
        .string()
        .trim()
        .min(1, 'Enter the user’s name.')
        .max(100, 'Use 100 characters or fewer.')
        .regex(namePattern, 'Enter a valid name.'),
      email: z
        .string()
        .trim()
        .min(1, 'Enter an email address.')
        .max(160, 'Use 160 characters or fewer.')
        .email('Enter a valid email address.')
        .transform((value) => value.toLowerCase()),
      phone: z
        .string()
        .trim()
        .max(30, 'Use 30 characters or fewer.')
        .refine(
          (value) => value === '' || (/^[\d\s()+.-]+$/.test(value) && /\d/.test(value)),
          'Enter a valid phone number.',
        ),
      phoneCountry: z.enum(['US', 'MX']).default('US'),
      role: userRoleSchema,
      allProjects: z.boolean(),
      projectAccess: z.array(z.number().int().positive()),
      customerServiceAccess: z.boolean().default(false),
      isActive: z.boolean(),
    })
    .superRefine((data, context) => {
      if (data.phone && !normalizePhoneNumber(data.phone, data.phoneCountry)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['phone'],
          message: 'Enter a 10-digit U.S. or Mexico phone number.',
        })
      }

      // Scoped roles limited to a list need at least one project, otherwise
      // they would be locked out of everything.
      if (
        isScopedRole(data.role) &&
        !data.allProjects &&
        data.projectAccess.length === 0
      ) {
        context.addIssue({
          code: 'custom',
          path: ['projectAccess'],
          message: 'Select at least one project for this role.',
        })
      }

      // Catch duplicates immediately in the form. Supabase Auth remains the
      // authoritative uniqueness check in case another admin changed it.
      const emailAlreadyExists = users.some(
        (item) =>
          item.id !== currentUserId &&
          item.email.trim().toLowerCase() === data.email,
      )

      if (emailAlreadyExists) {
        context.addIssue({
          code: 'custom',
          path: ['email'],
          message: 'This email address is already in use.',
        })
      }
    })
    .transform((data) => {
      const { phoneCountry, ...savedUser } = data
      return {
        ...savedUser,
        customerServiceAccess: canHaveCustomerServiceAccess(data.role) && data.customerServiceAccess,
        phone: normalizePhoneNumber(data.phone, phoneCountry),
      }
    })
}
