---
'@swirls/shuttle': minor
---

Shuttle runs on Looms 0.40.3. A model's reply that reaches the output limit no longer ends the agent's work as if it were the answer: Shuttle's model adapter says why each reply ended, and Looms has the model go on, up to twice in a row, then fails the exchange. Looms records each cut-off reply as `agent.turn.cut_off` in the session log. An approval decided with Looms' new `revise` outcome is not an approval: a pull request gate it decides does not publish, and the events view says the approval was sent back for revision.
