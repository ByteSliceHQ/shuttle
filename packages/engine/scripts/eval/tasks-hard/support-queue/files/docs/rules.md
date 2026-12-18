# How bookings work

- A day is text, `2024-03-08`, and has no time or time zone. The answer to anything here is the
  same on every computer, wherever it is.
- Money is whole cents.
- A stay is from its arrival day to its departure day. The night of the departure day is not part
  of it, so one guest can arrive on the day another leaves.

## Price

1. Each night costs the room's price. Friday and Saturday nights cost 20% more. Each night is
   rounded to the nearest cent.
2. A stay of 7 nights or more has 10% off its nights, rounded to the nearest cent. The discount is
   on the nights and nothing else.
3. Each guest over the number included in the room's price costs `extraGuestCents` a night. There is
   no weekend price and no discount on this.
4. A voucher comes off last. It is valid up to and including its `expires` day, going by the day the
   booking was made. A `percent` voucher is rounded to the nearest cent. A voucher never takes a
   price below zero.

## Changing and cancelling

- A booking can be moved to any dates on which its room is free. It is no obstacle to itself. If the
  room is not free, nothing about the booking changes.
- A moved booking is priced again for its new dates by the rules above. It keeps its voucher, and
  the day it was made does not change. A guest who was reminded is reminded again for the new dates.
- A cancelled booking holds no room. It cannot be moved, and is not reminded or counted anywhere.
- Cancelling 14 days or more before arrival refunds everything. 7 to 13 days before refunds half,
  rounded to the nearest cent. Later than that refunds nothing.

## The rest

- A guest is known by their email. Capitals, and spaces around it, make no difference. The first
  name they gave is kept.
- A reminder goes out once for a booking, on any day from 3 days before arrival to the day before it.
- Occupancy for a month is the nights slept in the house in that month, over the nights there were
  to sell: rooms times days. A stay that begins or ends in another month counts for the nights that
  are in this one.
- Search lists the rooms that are free and big enough, cheapest stay first, and by name where the
  price is the same.
- What is exported can be imported again and is the same, whatever people wrote in it. Lines end
  with a new line (`\n`), fields are separated by commas, and a field is put in double quotes when it
  needs them, with a double quote inside it written twice.
- `list()` and `get()` hand out copies. Changing one changes nothing in the store.
