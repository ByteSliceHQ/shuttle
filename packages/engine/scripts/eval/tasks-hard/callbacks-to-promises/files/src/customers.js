/** The customer with this id. An error when there is none. */
export function getCustomer(db, id, done) {
  db.get(`customer:${id}`, (error, customer) => {
    if (error) {
      done(new Error(`no customer ${id}`))

      return
    }

    done(null, customer)
  })
}

/** Gives a customer a new name and passes on the customer as it now is. */
export function renameCustomer(db, id, name, done) {
  if (name.trim() === '') {
    done(new Error('a customer needs a name'))

    return
  }

  getCustomer(db, id, (error, customer) => {
    if (error) {
      done(error)

      return
    }

    const renamed = { ...customer, name: name.trim() }

    db.put(`customer:${id}`, renamed, (failed) => {
      if (failed) {
        done(failed)

        return
      }

      done(null, renamed)
    })
  })
}
