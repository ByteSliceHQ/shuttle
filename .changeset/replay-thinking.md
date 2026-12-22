---
'@swirls/shuttle': minor
---

A model that thinks between tool calls is given its own earlier thinking back.

Shuttle's agents dropped it after every reply, so a model such as DeepSeek or Claude started each turn from its tool results alone. It is now kept on the message and sent back the way the provider sent it. A turn's usage also says how much of it the provider's cache served and how much went on thinking, when the provider reports it.
