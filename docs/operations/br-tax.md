# Imposto de Renda (Brasil) plugin

Checks a Brazilian income tax declaration of an individual (IRPF) that you attach, and shows legal ways to pay less while the year is open. It is not an official service. Research and next phases: [plans/036](../../plans/036-brazilian-income-tax.md).

- **Sign-in:** none. Receita Federal has no API that gives a person their own declaration, and its [terms of use](https://www.gov.br/receitafederal/pt-br/acesso-a-informacao/lgpd/termo-de-uso) forbid robots. You download the file yourself.
- **Tools:** `rules` (limits of a year and their sources) and `review` (calculation and findings). Both only read.
- **Years:** 2025 and 2026. Any other year is refused.
- **Code:** `apps/server/src/modules/integrations/plugins/br-tax/`.

## Set up

1. Open **Studio > Plugins > Imposto de Renda (Brasil)**, activate it and choose the bots.
2. In its settings, set **Use of my tax documents** to allow. It is blocked until you do, and you can block it again.
3. Download the PDF of your declaration from [gov.br](https://www.gov.br/pt-br/servicos/obter-copia-de-declaracao-enviada-a-receita-federal) with your own silver or gold account. Never give a bot your gov.br password.
4. Attach the PDF in your own chat with the bot and ask it to check the declaration.

## Your data

A declaration has your CPF, income, assets, dependants and health expenses. Its text goes to the **model provider of the bot** and stays in the conversation. The plugin itself stores nothing and calls no other service. The setting blocks the plugin, not the chat: a file you attach reaches the bot even when the plugin is blocked. For data that must not leave your server, use a bot that runs on a local model.

It works only in your own chat with the bot, not in rooms, routines, loops or conversations with outside people, and not from a configuration shared by the workspace.

## What it tells you

- The tax in both models (simplified and itemized), and which one costs less.
- Payers that are missing or different, dependants with no income, medical expenses without a receipt, missing carnê-leão, and net worth that grew more than the income.
- Until 31 December: PGBL and donations to children's and older people's funds.
- From 2026: dividends above R$ 50,000 in a month, and a warning when the minimum tax on high incomes may apply.

When the recalculated tax does not match the tax printed in the document, it gives no advice: a figure was misread, or the declaration has something the plugin does not cover.

**Not checked:** capital gains, stock market, rural activity, assets abroad, income accumulated from earlier years, and the amount of the minimum tax. Confirm with an accountant before you act.

## Every year

Add the new year to `rules.ts` from the [official tables](https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/tabelas), and set `filingDeadline` when it is published.
