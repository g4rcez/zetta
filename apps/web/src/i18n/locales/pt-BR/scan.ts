import type { Catalog } from "../../catalog";
import type { scan as en } from "../en/scan";

export const scan = {
  title: "Ler código",
  lede: "Leia um QR code com segurança, ou o código de barras de um produto para ver o que a regra de rotulagem da ANVISA diz sobre ele.",
  camera: {
    product: "Ler um produto",
    qr: "Ler um QR code",
    onlyApp:
      "A câmera funciona no app do Zetta no celular. Aqui você pode digitar o número do produto.",
    oldApp: "Esta versão do app não lê códigos aqui. Atualize o app do Zetta.",
    unavailable: "A câmera não está disponível. Permita o acesso nos ajustes do celular.",
  },
  qr: {
    result: "O que o QR code diz",
    goesTo: "Este link leva para",
    text: "Isto é texto. O Zetta não o abre.",
    open: "Abrir no navegador",
    copy: "Copiar",
    copied: "Copiado",
    copyFailed: "Não foi possível copiar.",
    notEncrypted: "O link não é criptografado (http). Não digite senha nem cartão nele.",
    lookalike:
      "O nome do site tem acentos ou letras de outro alfabeto, que podem imitar um site conhecido. Confira antes de abrir.",
    ipAddress: "O link leva para um número, não para o nome de um site. Abra só se você o conhece.",
    credentials:
      "O Zetta não abre este link: ele esconde o site verdadeiro atrás de outro nome, um golpe comum.",
    signIn:
      "Este é um código de login do Zetta. Se for seu, leia-o na lista de servidores. O código de outra pessoa faria você entrar na conta dela.",
  },
  product: {
    number: "Número abaixo do código de barras",
    lookUp: "Consultar",
    badCode: "Este não é o número de um produto. Confira os dígitos ou leia de novo.",
    storeCode:
      "O mercado criou este código para os próprios itens, como queijo ou pão pesados na hora. Não há o que consultar: leia a etiqueta.",
    notFound: "Ninguém cadastrou {{code}} na base de produtos ainda. Leia a embalagem.",
    busy: "A base de produtos está ocupada. Tente de novo em um minuto.",
    unreachable: "A base de produtos não respondeu. Tente de novo em instantes.",
    noName: "Produto sem nome",
    notFood: "Isto não é um alimento, então a regra de rotulagem nutricional não se aplica.",
  },
  label: {
    title: "Rótulo frontal da ANVISA",
    rule: "Regra: IN 75/2020",
  },
  seal: {
    applies: "Um alimento que atinge um limite precisa ter a lupa com “ALTO EM” na embalagem.",
    exempt:
      "A ANVISA não permite a lupa “ALTO EM” neste tipo de alimento, seja qual for o teor. As quantidades continuam valendo.",
    depends:
      "Este tipo de alimento só tem a lupa “ALTO EM” se receber açúcar, gordura ou sódio. Confira a embalagem.",
  },
  verdict: { high: "Alto", below: "Abaixo", unknown: "Não se sabe" },
  value: {
    ofLimit: "{{value}} (limite {{limit}})",
    unknown: "Sem quantidade confiável: leia a embalagem.",
  },
  per: { solid: "Quantidades por 100 g.", liquid: "Quantidades por 100 ml." },
  nutrient: {
    addedSugars: "Açúcar adicionado",
    saturatedFat: "Gordura saturada",
    sodium: "Sódio",
    energy: "Valor energético",
    carbohydrates: "Carboidratos",
    sugars: "Açúcares totais",
    fat: "Gorduras totais",
    protein: "Proteínas",
    fiber: "Fibras",
  },
  allergens: {
    title: "Alergênicos",
    contains: "Contém:",
    mayContain: "Pode conter:",
    check: "Podem faltar outros aqui. Se você tem alergia, leia a embalagem.",
    none: "Ninguém registrou alergênicos deste produto. Isso não quer dizer que não tenha: leia a embalagem.",
  },
  allergen: {
    gluten: "glúten",
    milk: "leite",
    eggs: "ovos",
    nuts: "castanhas",
    peanuts: "amendoim",
    soybeans: "soja",
    fish: "peixe",
    crustaceans: "crustáceos",
    molluscs: "moluscos",
    sesame: "gergelim",
    celery: "aipo",
    mustard: "mostarda",
    lupin: "tremoço",
    sulphites: "sulfitos",
  },
  facts: {
    title: "Nutrição e ingredientes",
    ingredients: "Ingredientes:",
    additives: "Aditivos:",
  },
  source: {
    pack: "O que vale é a embalagem. Estes dados vêm de uma base aberta que qualquer pessoa edita:",
    openFoodFacts: "Open Food Facts",
    updated: "(atualizado em {{when}})",
    irregular: "O Zetta não verifica recolhimentos nem proibições. Consulte a marca em",
    irregularLink: "ANVISA, produtos irregulares",
  },
} satisfies Catalog<typeof en>;
