/** The customer with this id. Rejects when there is none. */
export async function getCustomer(db, id) {
  try {
    return await db.get(`customer:${id}`)
  } catch {
    throw new Error(`no customer ${id}`)
  }
}

/** Gives a customer a new name and resolves with the customer as it now is. */
export async function renameCustomer(db, id, name) {
  if (name.trim() === '') {
    throw new Error('a customer needs a name')
  }

  const customer = await getCustomer(db, id)
  const renamed = { ...customer, name: name.trim() }

  await db.put(`customer:${id}`, renamed)

  return renamed
}
