import { Alert, AlertTitle, Box } from '@mui/material'
import { useAuth } from './useAuth.js'
import { isRoleAllowed, rolesOf } from '../authorization/roleAccess.js'

export default function RequireRole({ allowedRoles, children }) {
  const { profile } = useAuth()

  if (isRoleAllowed(rolesOf(profile), allowedRoles)) return children

  return (
    <Box sx={{ p: { xs: 2.5, md: 4 } }}>
      <Alert severity="error" variant="outlined">
        <AlertTitle>Access denied</AlertTitle>
        Your role does not use this page. Ask an administrator if you need access.
      </Alert>
    </Box>
  )
}
