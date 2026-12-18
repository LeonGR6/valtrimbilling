import { contactTypeLabels, emptyContact } from '../../builder-contacts'
import { useBuilderContacts } from '../../builder-contacts/context/useBuilderContacts.js'
import { useBuilders } from '../../builders/context/useBuilders.js'
import { usePeople } from '../../people/context/usePeople.js'
import { emptyPerson } from '../../people/data/people.js'
import { jobContactRoles } from '../data/jobContactRoles.js'
import { contactTypesToAdd } from '../utils/jobAssignments.js'

/**
 * Adding and fixing contacts from the Job form, as the props JobDialog takes: undefined where the
 * person may not change them. `addMissingTypes(form)` runs before the Job is saved.
 */
export function useJobContactActions() {
  const { builders } = useBuilders()
  const { people, canManageContacts, createContact, updateContact } = usePeople()
  const {
    contacts,
    canManageBuilderContacts,
    createBuilderContact,
    updateBuilderContact,
  } = useBuilderContacts()

  const onCreateContact = async (draft, builderName, type) => {
    const builderId = builders.find((builder) => builder.name === builderName)?.id
    if (!builderId) throw new Error('Select a persisted Builder before adding a contact.')

    return createBuilderContact({
      ...emptyContact,
      ...draft,
      typeName: contactTypeLabels[type],
      builderId,
      isActive: true,
    })
  }

  const onUpdateContact = (contactId, draft) => {
    const existing = contacts.find((contact) => contact.id === contactId)
    if (!existing) throw new Error('That contact no longer exists.')

    return updateBuilderContact(contactId, { ...existing, ...draft })
  }

  const onCreateCompanyContact = (draft, type) =>
    createContact({ ...emptyPerson, ...draft, types: [type], isActive: true })

  const onUpdateCompanyContact = (contactId, draft) => {
    const existing = people.find((person) => person.id === contactId)
    if (!existing) throw new Error('That contact no longer exists.')

    return updateContact(contactId, { ...existing, ...draft })
  }

  // A person picked for a role they do not have yet gets that type first, because the Job only
  // accepts contacts of the matching type.
  const addMissingTypes = async (form) => {
    for (const { person, types } of contactTypesToAdd(form, people, jobContactRoles)) {
      await updateContact(person.id, { ...person, types })
    }
  }

  return {
    addMissingTypes,
    contactActions: {
      onCreateContact: canManageBuilderContacts ? onCreateContact : undefined,
      onUpdateContact: canManageBuilderContacts ? onUpdateContact : undefined,
      onCreateCompanyContact: canManageContacts ? onCreateCompanyContact : undefined,
      onUpdateCompanyContact: canManageContacts ? onUpdateCompanyContact : undefined,
    },
  }
}
