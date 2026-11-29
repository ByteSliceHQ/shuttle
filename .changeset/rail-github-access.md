---
'@swirls/shuttle': patch
---

The collapsed sidebar has a GitHub icon at the bottom that leads to `{ page: 'github' }`. Its tooltip and screen-reader label read "GitHub access", or "Connect GitHub" when no account is connected. The expanded sidebar's GitHub link now has the same screen-reader label, without the account names, and its "Connect GitHub" button is highlighted while the GitHub page is open.
