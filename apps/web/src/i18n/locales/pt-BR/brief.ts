import type { Catalog } from "../../catalog";
import type { brief as en } from "../en/brief";

export const brief = {
  schedule: {
    title: "Resumo",
    description:
      "Seu Chief escreve uma mensagem com o que espera por você, o que seus bots estão fazendo, o que terminou e o que falhou ou parou. O que não pode esperar chega na hora; o resto espera o resumo.",
    mode: "Resumo do seu Chief",
    on: "Ligado",
    off: "Desligado",
    days: "Dias",
    at: "Primeiro resumo do dia",
    every: "Depois",
    onceADay: "Só uma vez por dia",
    everyHours_one: "A cada hora até as 20:00",
    everyHours_many: "A cada {{count}} horas até as 20:00",
    everyHours_other: "A cada {{count}} horas até as 20:00",
    preview: "Resumos às {{times}} ({{timezone}}). Mude o fuso horário no seu perfil.",
    quiet: "Quando nada mudou e nada espera, seu Chief não escreve nada.",
    save: "Salvar horários do resumo",
    saved: "Horários do resumo salvos.",
    issue: {
      time: "Escolha um horário.",
      days: "Escolha pelo menos um dia, ou desligue o resumo.",
      interval: "Escolha de quanto em quanto tempo vem o resumo depois do primeiro.",
    },
  },
  marks: {
    question: "Valeu avisar?",
    useful: "Útil",
    notUseful: "Não foi útil",
    paused:
      "Este bot parou de levantar itens do dia a dia para você. Ligue de novo pelo cartão ou pela página dele.",
  },
  raising: {
    title: "O que vale levantar com você",
    intro:
      "Uma linha por marca que você deu a um cartão deste bot, a mais nova primeiro. O bot lê antes de levantar qualquer coisa para você. Edite à vontade: só as linhas mais novas ficam.",
    on: "Levanta itens do dia a dia",
    paused:
      "{{name}} parou de levantar itens do dia a dia para você depois que vários ficaram sem resposta ou foram marcados como Não foi útil. O que não pode esperar ainda chega até você.",
    turnOn: "Ligar de novo",
    resumed: "Ele volta a levantar itens do dia a dia.",
    list: "O que vale e o que não vale levantar",
    placeholder: "Útil: notas fiscais acima de 1.000",
    count_one: "{{count}} de {{max}} linhas",
    count_many: "{{count}} de {{max}} linhas",
    count_other: "{{count}} de {{max}} linhas",
    save: "Salvar lista",
    saved: "Lista salva.",
  },
} satisfies Catalog<typeof en>;
