# Data-driven narrative

`src/data/prototype.json` contains the demo events and Portuguese/English texts. Zod validates the JSON boundary. `NarrativeEngine` reads world state, evaluates conditions, uses isolated deterministic RNG streams, and submits atomic command proposals to the common resolver. No DOM or renderer is imported.

The event IDs are `neighbour-greeting`, `coastal-warning`, and `found-keepsake`. The first supports persistent social interaction; the second reacts to regional rain/storms; the third introduces an optional marina rumour without confirming supernatural facts. They use the same adult citizen records as the population engine.

```ts
const narrative = new NarrativeEngine({ world, rng, scheduler, resolver, bus });
narrative.install();
const result = narrative.trigger('neighbour-greeting', citizenId);
if (result.occurred) {
  const choices = narrative.availableChoices(result.occurrenceId!);
  narrative.choose(result.occurrenceId!, choices[0]!.id);
}
```

Text selection uses locale fallback, eligible variants, priority, and weighted deterministic selection. Missing variants fall back to an explicitly referenced generic text. Missing variables fail validation. Inspecting choice labels does not consume RNG. Gameplay state, cooldowns, unresolved choices and pending follow-ups survive save/load; callbacks are registered again by `install()` without duplicating tasks. Automatic follow-up chains are capped at 16, have positive delays, and are serialized in scheduler payloads. A deliberate player choice starts a new chain.

Conditions cover adult age, flags, weather, biomes, needs, personality, trust/affinity toward the player, inventory ownership, knowledge, clock hours and explicit consent. Consequences can change relationships, needs, memories, knowledge and flags; transfer existing money/items; and schedule events. Transfers cannot manufacture resources, and a rejected consequence rolls back the whole choice. Passive events may have immediate consequences and no choices.

The default categories enable social, weather and mystery events. Violence and intimacy require configuration; intimacy definitions require explicit consent and adults. Consent is an explicit integration API (`setConsent`), never inferred from relationship scores. Revocation is checked again when committing a delayed choice. No explicit sexual content is included. Configured categories may be hidden, and unresolved events can be skipped without applying their choice consequences.

Run `npm run validate:content`. To inspect another pack, use `npm run validate:content -- --file path/to/pack.json`. Add `--templates path/to/new-templates.json` to create missing author records; existing files are never overwritten. Blank generated texts are author work, not runtime content. The coverage validator reports schema failures, references, untranslated IDs, empty choices, unused texts, unknown variables, contradictory conditions, categories and follow-up cycles. Its impossibility analysis is conservative: it detects direct contradictions, not every future-state reachability question.
