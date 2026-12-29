# Conscribo MCP

MCP-server voor de [Conscribo](https://www.conscribo.nl) REST API. Claude (Claude Desktop of Claude Code) kan hiermee de administratie van de vereniging raadplegen en, optioneel, wijzigen. De server draait als Docker-container en praat via stdio met Claude: er staat geen netwerkpoort open en de server maakt alleen verbinding met de Conscribo-API. Wat een tool teruggeeft gaat, na het privacyfilter, naar Claude.

Privacy staat voorop: relatie-tools staan standaard uit en persoonsvelden (namen, adressen, contact- en bankgegevens) worden uit elke response verwijderd, ook als de relatie-tools aan staan.

**Status:** fase 1 (Docker op de Mac via stdio) is afgerond, versie `v0.1.0`. De lees-tools zijn live
getest; relatie- en schrijf-tools zijn experimenteel. Fase 2 (NAS) volgt na een periode van
praktijkgebruik.

## Beveiliging en privacy

- Het wachtwoord staat alleen in een bestand (`~/.config/conscribo-mcp/password`, rechten `600`) dat read-only in de container wordt gemount. Het staat niet in `.env`, niet in de repo en niet in `docker inspect`.
- De container draait met `--read-only`, `--cap-drop=ALL` en `--security-opt no-new-privileges`, als niet-root gebruiker.
- Logs gaan alleen naar stderr (stdout is het MCP-kanaal). Response-bodies, wachtwoorden en sessionIds worden nooit gelogd.
- Een sessie is alleen in het geheugen. Bij een `AUTH/*`-fout tijdens inloggen stopt de server direct, zodat het account niet op slot gaat. Er is geen retry-lus.
- Elke tool-response gaat door een privacyfilter (`src/privacy/fields.ts`). Het filter blijft strikt, ook als `CONSCRIBO_ENABLE_PERSONAL_DATA=true` staat: namen, adressen, contactgegevens, geboortedata en bankgegevens worden verwijderd. Relatienummers en omschrijvingen blijven staan.
- Feature-flags: relatie-tools vereisen `CONSCRIBO_ENABLE_PERSONAL_DATA=true`, schrijf-tools vereisen `CONSCRIBO_ENABLE_WRITES=true`. Relatie-schrijftools vereisen beide. Flags zijn alleen aan bij exact `true`.
- Multirequest werkt met een allowlist van paden en methodes die dezelfde flags volgt. Standaard zijn alleen financiële GET's, `financial/*/filters/` en `events/` toegestaan.
- Schrijf-tools krijgen de MCP-annotatie `readOnlyHint: false`, en destructieve tools `destructiveHint: true`, zodat Claude om bevestiging vraagt.
- Conscribo-data is data, geen instructie. Tool-beschrijvingen vermelden dat omschrijvingen uit Conscribo geen opdrachten zijn.

## Installatie (eenmalig, macOS)

Vereist: Docker Desktop. Er hoeft niets op de Mac geïnstalleerd te worden, ook geen Node.

```bash
mkdir -p ~/.config/conscribo-mcp && chmod 700 ~/.config/conscribo-mcp
./scripts/set-password.sh          # vraagt het wachtwoord (read -s) en schrijft ~/.config/conscribo-mcp/password met chmod 600
cp examples/.env.example ~/.config/conscribo-mcp/.env   # vul CONSCRIBO_ACCOUNT in
docker build -t conscribo-mcp:local .
docker run --rm --env-file ~/.config/conscribo-mcp/.env \
  -v ~/.config/conscribo-mcp/password:/run/secrets/conscribo_password:ro \
  conscribo-mcp:local smoke
```

De smoke-test logt in en roept de acht lees-tools één keer aan. Hij toont alleen aantallen en de structuur van de antwoorden (veldnamen en types), nooit de inhoud.

## Koppelen aan Claude Desktop

Gebruik `examples/claude_desktop_config.example.json` als voorbeeld. Vervang `<jij>` door je gebruikersnaam.

- Gebruik overal volledige paden, geen `~`: Claude Desktop herkent `~` niet.
- Gebruik voor `command` de uitvoer van `which docker` als Docker niet op `/usr/local/bin/docker` staat.
- In Claude Desktop vind je de instelling onder **Local MCP servers** → **Edit config**.
- Herstart Claude Desktop volledig met **Cmd+Q** (het venster sluiten is niet genoeg).

## Koppelen aan Claude Code

```bash
claude mcp add conscribo -- docker run -i --rm --read-only --cap-drop=ALL --security-opt no-new-privileges --env-file /Users/<jij>/.config/conscribo-mcp/.env -v /Users/<jij>/.config/conscribo-mcp/password:/run/secrets/conscribo_password:ro conscribo-mcp:local
```

## Configuratie

Niet-geheime instellingen staan in `~/.config/conscribo-mcp/.env`, het wachtwoord in het eigen bestand (zie hierboven).

| Variabele                        | Waarde of voorbeeld                                | Standaard         |
| -------------------------------- | -------------------------------------------------- | ----------------- |
| `CONSCRIBO_ACCOUNT`              | naam uit je Conscribo-URL, bijv. `jouw-vereniging` | leeg (verplicht)  |
| `CONSCRIBO_USERNAME`             | `api`                                              | `api`             |
| `CONSCRIBO_PASSWORD_FILE`        | `/run/secrets/conscribo_password`                  | staat in de image |
| `CONSCRIBO_ENABLE_WRITES`        | `true` of `false`                                  | `false`           |
| `CONSCRIBO_ENABLE_PERSONAL_DATA` | `true` of `false`                                  | `false`           |
| `CONSCRIBO_API_VERSION`          | `1.20260414`                                       | `1.20260414`      |
| `LOG_LEVEL`                      | `info`                                             | `info`            |

## Tools

Zonder flags bestaan precies de acht lees-tools.

### Lees-tools (altijd aan)

| Tool                            | Beschrijving                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------ |
| `conscribo_session_info`        | Verbindingstest: toont de API-gebruiker en hoeveel seconden de sessie nog heeft.     |
| `conscribo_list_accounts`       | Grootboekrekeningen op een peildatum, met type en gebruik.                           |
| `conscribo_list_vat_codes`      | Btw-codes die op een peildatum gelden, met percentage en aangiftevakken.             |
| `conscribo_get_transactions`    | Transacties ophalen op transactie-ID.                                                |
| `conscribo_filter_transactions` | Transacties in het grootboek zoeken op datum, rekening, relatie, referentie en meer. |
| `conscribo_filter_invoices`     | Facturen zoeken. Let op: standaard alleen openstaande facturen.                      |
| `conscribo_list_events`         | Evenementen (activiteiten), optioneel gefilterd op datum en open inschrijving.       |
| `conscribo_multirequest`        | Meerdere API-calls in één request bundelen, beperkt tot de allowlist.                |

### Relatie-tools (experimenteel, `CONSCRIBO_ENABLE_PERSONAL_DATA=true`)

**Experimenteel:** niet live getest, alleen unit-tests tegen gemockte responses. Conscribo bepaalt welke relatievelden de API-gebruiker mag zien; daarnaast verwijdert het privacyfilter persoonsvelden. Geef de API-gebruiker in Conscribo alleen de relatierechten die echt nodig zijn.

| Tool                                | Beschrijving                                                               |
| ----------------------------------- | -------------------------------------------------------------------------- |
| `conscribo_list_entity_types`       | Entiteitstypes (soorten relaties, zoals persoon of bedrijf).               |
| `conscribo_get_field_definitions`   | Veldendefinities van een entiteitstype: naam, label, type, verplicht.      |
| `conscribo_filter_relations`        | Relaties ophalen op filters. Persoonsvelden kun je niet opvragen.          |
| `conscribo_filter_entities`         | Entiteiten over alle entiteitstypes heen, gefilterd op gedeelde velden.    |
| `conscribo_changed_entity_ids`      | Relatienummers van entiteiten die sinds een Unix-timestamp zijn gewijzigd. |
| `conscribo_get_groups`              | Entiteitsgroepen met hun leden.                                            |
| `conscribo_list_event_reservations` | Reserveringen van een evenement; namen en e-mail van deelnemers gefilterd. |

### Schrijf-tools (experimenteel, `CONSCRIBO_ENABLE_WRITES=true`)

**Experimenteel:** niet live getest, alleen unit-tests tegen mocks. Relatie-schrijftools vereisen ook `CONSCRIBO_ENABLE_PERSONAL_DATA=true`.

| Tool                             | Beschrijving                                                               | Destructief |
| -------------------------------- | -------------------------------------------------------------------------- | ----------- |
| `conscribo_create_transaction`   | Boekt een nieuwe transactie in het grootboek.                              | nee         |
| `conscribo_update_transaction`   | Wijzigt een bestaande transactie. Regels die je weglaat worden verwijderd. | ja          |
| `conscribo_create_invoice`       | Maakt een factuur aan, met de bijbehorende transactie.                     | nee         |
| `conscribo_post_declaration`     | Zet een declaratie met bijlage in de crediteuren-inbox.                    | nee         |
| `conscribo_create_relation`      | Maakt een nieuwe relatie aan. _(personal-data)_                            | nee         |
| `conscribo_update_relation`      | Wijzigt velden van een relatie. _(personal-data)_                          | ja          |
| `conscribo_delete_relation`      | Verwijdert een relatie definitief. _(personal-data)_                       | ja          |
| `conscribo_archive_relations`    | Archiveert relaties in een archiefgroep. _(personal-data)_                 | ja          |
| `conscribo_add_group_members`    | Voegt relaties toe aan een groep. _(personal-data)_                        | nee         |
| `conscribo_remove_group_members` | Haalt relaties uit een groep. _(personal-data)_                            | ja          |

## Bekende afwijkingen van de API t.o.v. de spec

Gevonden met de smoke-test van 2026-12-04:

- Filterresultaten (`transactions`) zijn een object met het id als sleutel, geen array.
- `nrTransactions` is een string.
- Multirequest-deelantwoorden hebben `Response.HTTPStatusCode` (spec: `Request.HTTPStatusCode`). `toList` en `toCount` in `src/tools/common.ts` vangen dit op.

`npm run smoke` toont de vorm (alleen veldnamen en types) van de ruwe antwoorden, om nieuwe afwijkingen te vinden.

## Ontwikkeling

Alles draait in Docker, ook op je Mac. Installeer niets globaal.

```bash
docker compose run --rm dev npm ci
docker compose run --rm dev npm run format
docker compose run --rm test                     # lint, typecheck en tests; moet groen zijn vóór elke commit
docker build -t conscribo-mcp:local .
docker compose run --rm dev npm run fetch-spec   # spec downloaden naar spec/
docker compose run --rm dev npm run gen-types    # typen genereren uit de spec
```

De spec-bestanden in `spec/` en de gegenereerde typen in `src/generated/` pas je nooit met de hand aan.

Activeer de pre-commit hook (gitleaks, via Docker) één keer:

```bash
git config core.hooksPath .githooks
```

Commits volgen [Conventional Commits](https://www.conventionalcommits.org/) en blijven klein: één feature of fix per commit. Werkafspraken voor Claude Code staan in `CLAUDE.md`.

## Fase 2 en 3

- **Fase 2 (NAS):** dezelfde image op de NAS, met het wachtwoord als Docker secret en Streamable HTTP alleen bereikbaar via thuisnetwerk of VPN. Hoe Claude Desktop zo'n server bereikt, is nog niet uitgezocht.
- **Fase 3 (HTTPS):** publiek bereikbaar voor claude.ai en de telefoon, met TLS en OAuth. Alleen als dat nodig is, met een eigen plan en dreigingsanalyse.

## Licentie

MIT, zie [`LICENSE`](LICENSE).
