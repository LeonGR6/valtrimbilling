import { catalogTableSx } from '../../../components/common/CatalogPage/catalogStyles.js'

/** The lists of Hyphen Orders: on a phone, less air at the sides of each cell. */
export const listTableSx = {
  ...catalogTableSx,
  '& .MuiTableCell-root': { ...catalogTableSx['& .MuiTableCell-root'], px: { xs: 1, sm: 2 } },
}
