# 036. Brazilian income tax plugin

**Goal:** a person gives a bot their own tax documents, and the bot tells them what looks wrong, what they can still do to pay less tax legally, and by when. Every number comes from code, and every rule names its official source.

Research date: 2026-12-23. Only official sources (Receita Federal, Serpro, PGFN, Ministério da Fazenda) are used below.

## Status

Decided by the owner on 2026-12-23:

- Phase 1 serves **individuals and companies**. Individuals are built first (1a), companies next (1b).
- The text of a declaration may go to the bot's model provider **only when the person allows it**.
- Phase 3 waits for an e-CNPJ certificate, which the owner is looking for.

**1a is built** ([guide](../docs/operations/br-tax.md)), with one step open: nobody has tried the PDF of a real declaration yet. 1b, 2, 3 and 4 are open.

## Summary

- **There is no official API that gives a person their own IRPF declaration.** The free official route is that the person downloads it with their gov.br account.
- **Robots are forbidden.** The Receita Federal terms of use ban automatic collection without express authorization, so no bot signs in to e-CAC or Meu Imposto de Renda.
- **Recommendation:** first build a plugin that reads the documents the person attaches (free, no contract). Then, as a separate plugin, add Serpro's paid Integra Contador API for people who have a company and an e-CNPJ certificate.
- **The declaration is not made at the end of the year.** It is sent in the following year (23 March to 29 May in 2026). The end of the year is the last chance to _change_ the result, so the plugin needs two modes: plan before 31 December, and check before sending.

## What the official sources allow

| Route                                                                                                                                                                                            | What it gives                                                                                                                                                                                                                                                                                            | Who can use it                                                         | Decision                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------- |
| Copy of the declaration, downloaded by the person ([service](https://www.gov.br/pt-br/servicos/obter-copia-de-declaracao-enviada-a-receita-federal))                                             | PDF of each declaration, IRPF from 2008                                                                                                                                                                                                                                                                  | Anyone with a silver or gold gov.br account; free                      | **Phase 1**                                                   |
| [Pre-filled declaration](https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/preenchimento/declaracao-pre-preenchida)                                                          | What employers, banks, clinics, notaries and exchanges reported                                                                                                                                                                                                                                          | Same account, in the official site, app or program                     | The person uses it; we compare with it                        |
| [Carnê-Leão CSV import](https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/pagamento/carne-leao/manual)                                                                       | Loads income and expenses of a self-employed person                                                                                                                                                                                                                                                      | The person uploads the file                                            | **Phase 2**                                                   |
| [Integra Contador](https://apicenter.estaleiro.serpro.gov.br/documentacao/api-integra-contador/) (Serpro)                                                                                        | Tax status report, mailbox, payments, DARF, Simples, MEI, DCTFWeb. Tax status and mailbox accept a CPF. **No IRPF declaration service in its catalogue**                                                                                                                                                 | Only a company, with a paid contract and an e-CNPJ certificate         | **Phase 3**                                                   |
| [Receita Integra](https://www.cgibs.gov.br/upload/arquivos/202609/05164748-08-manual-de-integracao-tecnica-receita-integra-v-1-4.pdf) (OAuth 2.0, client credentials)                            | [CBS debits, credits, payments](https://www.gov.br/fazenda/pt-br/assuntos/noticias/2026/setembro/receita-federal-publica-nova-documentacao-tecnica-das-apis-de-apuracao-de-cbs) (free); [PGDAS-D](https://docs-integrarfb.estaleiro.serpro.gov.br/servicos/simples-nacional/pgdasd2027/) from 2027-02-01 | Credentials are issued to a company. PGDAS-D refuses a CPF as taxpayer | **Phase 4**; the PGDAS-D page still says "under construction" |
| [Compartilha Receita](https://www.gov.br/receitafederal/pt-br/acesso-a-informacao/perguntas-frequentes/compartilhamento) with [Consulta Renda](https://loja.serpro.gov.br/product/consultarenda) | Income data from the IRPF, with the person's signed authorization                                                                                                                                                                                                                                        | Recipients enabled by Serpro; the product targets credit analysis      | Not now: wrong purpose and a contract per install             |
| Sign in with gov.br                                                                                                                                                                              | Identity only (`openid`, `email`, `profile`, trust level)                                                                                                                                                                                                                                                | Not checked for private companies                                      | Not useful: it carries no tax data                            |
| Browser automation of e-CAC                                                                                                                                                                      | Everything                                                                                                                                                                                                                                                                                               | Nobody without authorization                                           | **Never**                                                     |

The [terms of use](https://www.gov.br/receitafederal/pt-br/acesso-a-informacao/lgpd/termo-de-uso) (updated 2026-06-11) set four hard limits:

- 7.2.2: no bots, spiders or scrapers without express authorization.
- 7.1.3: the password is personal and may be used only by its owner.
- 7.2.4: no official screens inside a WebView. Links open in the person's own browser.
- The agency's names and brand are protected. The plugin is called **Imposto de Renda (Brasil)**, uses a generic icon, and says that it is not an official service.

A violation can block the person's access, and that of the third party who made it possible.

### Why PDF and not the `.DEC` file

The [official layouts page](https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/documentos-tecnicos/dirpf) stops at the 2023 program. A `.DEC` parser for 2024 to 2026 would be a guess about a tax document. The PDF needs no new parser: chat already extracts PDF text (`apps/server/src/modules/chat/extract.ts`, `unpdf`).

## What the person gets

### Mode A: plan the year (until 31 December)

| Suggestion                                                        | Rule                                                                                                                              | Source                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Simplified or itemized?                                           | Simplified takes 20% of taxable income, at most R$ 17,640.00 for 2026                                                             | [2026 tables](https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/tabelas/2026)                                                                                                                                                                                                                |
| PGBL contribution                                                 | Deductible up to 12% of taxable income. Needs social security contributions, with exceptions for retirees. VGBL is not deductible | [FAQ](https://www.gov.br/receitafederal/pt-br/acesso-a-informacao/perguntas-frequentes/imposto-de-renda/dirpf/deducoes/despesa-de-previdencia-privada), [P&R IRPF 2026](https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/perguntas-e-respostas/dirpf/p-r-irpf-2026-v1-00-2026-04-23.pdf) |
| Donation to children's or older people's funds                    | Up to 6% of the tax due during the year. In the declaration, 3% per type of fund. Itemized model only                             | [Guide](https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/passo-a-passo/destinacao-de-imposto-de-renda.pdf)                                                                                                                                                                               |
| Education and dependants                                          | R$ 3,561.50 per person; R$ 2,275.08 per dependant                                                                                 | 2026 tables                                                                                                                                                                                                                                                                                                      |
| Income near the new exemption (in the calculation, not a finding) | Tax falls to zero up to R$ 60,000.00 a year, and the reduction ends at R$ 88,200.00                                               | 2026 tables (Law 15,270/2025)                                                                                                                                                                                                                                                                                    |
| Dividends above R$ 50,000.00 in a month from one company          | 10% withheld on the whole amount, Simples companies included                                                                      | [P&R dividends](https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/perguntas-e-respostas/dirf/manual_padrao_rfb_per_tributacao_cotin_v-19-12-2025.pdf)                                                                                                                                     |
| Total income above R$ 600,000.00                                  | Minimum tax, up to 10%, first applied in the 2027 declaration                                                                     | [Public consultation](https://www.gov.br/fazenda/pt-br/assuntos/noticias/2026/novembro/receita-abre-consulta-publica-sobre-regulamentacao-da-tributacao-de-altas-rendas-e-de-lucros-e-dividendos). The rule was still a draft on 2026-12-02, so the plugin **warns and does not calculate**                      |

Each PGBL suggestion must also say that PGBL postpones tax, because the withdrawal is taxed. It is not free money.

**Why code must calculate, not the model.** Taxable income of R$ 120,000 and R$ 15,000 of deductions:

| Scenario                                         | Deduction used | Tax          |
| ------------------------------------------------ | -------------- | ------------ |
| Today, simplified wins                           | R$ 17,640.00   | R$ 17,244.34 |
| With the maximum PGBL (R$ 14,400), itemized wins | R$ 29,400.00   | R$ 14,010.34 |

The usual advice ("27.5% of 14,400") promises R$ 3,960.00. The real saving is **R$ 3,234.00**, because the person gives up the simplified discount.

### Mode B: check before sending (or correct a sent declaration)

These follow the [official main causes](https://www.gov.br/receitafederal/pt-br/acesso-a-informacao/perguntas-frequentes/imposto-de-renda/dirpf/malha/quais-os-principais-motivos-de) of a held declaration ("malha fina"):

- An income statement is attached, but its payer or amount is not in the declaration.
- A dependant is listed with no income. Ask; do not assume.
- A medical expense has no receipt, or is of a kind that is not deductible (glasses, medicine, vaccines, massage).
- The wrong model was chosen. It can be changed only until the deadline; other corrections are possible for five years.
- Wealth grew more than the declared income explains.
- Income from individuals or from abroad has no monthly [Carnê-Leão](https://www.gov.br/pt-br/servicos/apurar-carne-leao).

### Small companies (phase 1b)

- MEI: revenue against the R$ 81,000 limit, and the DASN-SIMEI by 31 May ([P&R MEI](https://www8.receita.fazenda.gov.br/simplesnacional/arquivos/manual/perguntaomei.pdf)). The copy online is from April 2025, so confirm the limit for 2027 before release.
- MEI debts: [Complementary Law 238/2026](https://www.gov.br/pgfn/pt-br/servicos/perguntas-frequentes/perguntas-frequentes-perdao-do-mei) cancels social security debts due up to 2026-10-13, automatically from 2027-01-01. The plugin must not tell a MEI to pay those now. ICMS and ISS are not cancelled.
- Simples Nacional: the choice for 2027 closed on 2026-09-30, no longer in January ([P&R Simples](https://www8.receita.fazenda.gov.br/simplesnacional/arquivos/manual/perguntaosn.pdf)).

Choosing between Simples, presumed and real profit is **out of scope**: it needs the company's books and an accountant.

## Phase 1a: individuals (built)

One built-in native plugin, `br-tax`, in `apps/server/src/modules/integrations/plugins/br-tax/`: `rules.ts` (one entry per calendar year), `review.ts` (calculation and findings), `index.ts` (tools, permission, gate). No secret, no table, no network call.

```text
person allows the use of tax documents in the plugin's settings
  -> downloads the PDF from gov.br and attaches it in chat   (chat/extract.ts reads it)
  -> bot copies the figures into br-tax.review
  -> code recalculates the tax and compares it with the declaration
  -> findings with rule, amount, deadline, source
  -> bot explains; the person acts in the official site
```

Safeguards:

1. **Permission.** The setting "Use of my tax documents" is blocked until the person allows it, and only a person's own configuration can give it.
2. **Misread numbers.** When the recalculated tax differs from the printed tax by more than one cent, the result has no findings. A year that has ended needs the printed tax.
3. **Unknown year.** Refused. Another year's table is never used.
4. **Private chats only.** Rooms, inbound conversations, loops and routines are refused by the plugin's gate.
5. **Honest limits.** Every result lists what was not checked.
6. **No filing.** Nothing is sent, corrected or paid.

Left out: deductible expenses that are not in the list above, and finding the smallest PGBL payment that is worth it.

## Phase 1b: companies, from documents

The same plugin gets a `company` tool: the person attaches the PGDAS-D statement, the DASN-SIMEI or the DAS, and the code checks the rules under "Small companies". Same permission, same gate, no e-CNPJ needed. Before it is built, two facts need an official 2026 source: the MEI limit for 2027, and how the exempt share of a MEI's profit goes into the owner's IRPF.

## Phase 2: self-employed people

`carne_leao_csv` turns a list of income and expenses into the [official import format](https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/documentos-tecnicos/escrituracao-do-carne-leao/escrituracao-carne-leao.zip): fields separated by `;`, at most 1,000 lines.

- The import **adds** to what is there and does not replace it, so the tool warns about loading the same file twice.
- The file goes out as an artifact, because a tool result is cut at 8,000 characters.
- Health receipts (Receita Saúde) are excluded: importing them issues a real receipt.

## Phase 3: Integra Contador (separate plugin, paid)

A second plugin, `integra-contador`, because it has a certificate, a cost and other permissions. Each person brings their own Serpro contract; Zetta is not the contractor.

- **First tools, read only:** tax status report (`SITFIS`), mailbox (`CAIXAPOSTAL`), payments (`PAGTOWEB`), last MEI declaration (`DASNSIMEI`), Simples statements (`PGDASD`).
- **Not included:** every `Declarar` service, and issuing DAS or DARF. They change a tax position, so they need their own plan with approval cards.
- **Authorization:** when the requester is not the taxpayer, the taxpayer grants a digital power of attorney for each service (`00002` tax status, `00006` mailbox, `00004` payments).
- **Cost trap:** Serpro charges for responses 200, 202 **and 403**. A refused call must not be retried, and the plugin needs a monthly call limit. Serpro's `Apoiar` and `Monitorar` paths are free.
- **Certificate:** `.p12` or `.pfx` plus its password, sealed in the connection store, which accepts at most 16,384 bytes for the whole configuration. There is no file field in `PluginField` today.
- **Personal accounts only:** refuse a team configuration, or one person's tax mailbox becomes visible to the workspace.

Start this phase only after a test proves that the compiled Bun server can open the certificate and authenticate. Serpro has a [demonstration environment](https://apicenter.estaleiro.serpro.gov.br/documentacao/api-integra-contador/pt/como_usar_a_demonstracao_da_api/) with fake data for the calls themselves.

## Phase 4: Receita Integra

CBS and PGDAS-D for companies. Wait for the final documentation and the release on 2027-02-01. Tokens last one hour and only two are issued per hour, so the token must be cached and shared between calls.

## Privacy

- A declaration holds CPF, income, assets, dependants, bank details and health expenses. The extracted text goes to **the model provider of that bot** and stays in the conversation, as with any attachment.
- **Limit of the permission:** it blocks the plugin, not the chat. A person who attaches a PDF without allowing the plugin has still sent its text to the bot, as with any file. The bot is told to ask for permission before the file, but that is an instruction to a model.
- The input is strict: a CPF or any unknown field is refused, and its value is not repeated in the error.
- The audit row records the tool name, not its arguments.
- Automatic memory is told not to save facts about the user, and the plugin tells the bot not to save figures. Both are instructions, not a block.
- The repository is public: tests use invented figures and never a real document.

## Verify

1. `cd apps/server && timeout 120 bun test src/modules/integrations/plugins/br-tax`, then `bun run verify`.
2. **Open:** attach the PDF of a real declaration on a local install. The recalculated tax must equal the printed tax to the cent. This also proves that the text of the official PDF can be extracted. If it cannot, the person types the summary figures.
3. **Open:** an accountant reads the rules and ten sample answers before release.

## Every year

The rules expire. Each January, add the new year's constant from the official tables page, and after the new P&R is published (April in 2026) review the limits. Until the 2027 rules are published, the plugin says "the 2027 deadline is not published yet" and does not repeat the 2026 dates.

## Not verified

- Serpro's prices: the page calculates them with a script and the table could not be read.
- The fields that Consulta Renda returns: its documentation was not found.
- Whether a private company may use gov.br sign-in.
- The text of Portaria RFB 81/2021, cited by the sharing service, was not read.
