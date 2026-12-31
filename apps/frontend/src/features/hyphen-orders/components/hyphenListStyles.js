import { catalogTableSx } from '../../../components/common/CatalogPage/catalogStyles.js'

/** Around a ledger (HyphenLedger.jsx): its rows follow the width of the list, not of the screen. */
export const ledgerSx = { containerType: 'inline-size', containerName: 'ledger', minWidth: 0 }

/** The lists of Hyphen Orders: on a phone, less air at the sides of each cell. */
export const listTableSx = {
  ...catalogTableSx,
  '& .MuiTableCell-root': { ...catalogTableSx['& .MuiTableCell-root'], px: { xs: 1, sm: 2 } },
}
