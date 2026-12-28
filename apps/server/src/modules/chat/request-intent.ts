/**
 * Did the person ask for an outward action (send mail, place a call) in their own words? The rule is shared; each policy file brings its
 * own words. It is deliberately strict in what it lets through: a miss is a card (one click), a false hit would let a bot act in their name.
 */
const strip = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ");

/** What a clause may start with before the verb: courtesy and linking words. */
const FILLER =
  "(?:(?:please|pls|plz|kindly|now|then|ok|okay|also|and|just|so|go ahead and|por favor|pf|porfa|agora|entao|depois|e|tambem|vai|ahora|luego|despues|y|tambien|pues)\\b[ ,]*)*";
const QUESTION_START =
  /^(?:what|how|should|did|do|does|is|are|was|were|why|when|who|which|can i|could i|que|como|devo|deveria|precisa|qual|quem|quando|por que|porque|cual|quien|cuando|debo|deberia|donde)\b/;

/** A command may follow "and", "then" or a comma ("read it and reply saying…"). */
const CLAUSE_SPLIT = /\s*(?:[;,]|\b(?:and then|and|then|e depois|depois|y luego|luego)\b)\s*/;

export function createRequestDetector({
  verb,
  notNow,
  content,
  forThePerson,
}: {
  /** Source of a regular expression: the verbs of the action, imperative or infinitive. */
  verb: string;
  /** A sentence about a draft, a suggestion, a hold or a refusal is not a request. */
  notNow: RegExp;
  /** Where the words to pass on begin: what comes after is the content, not the command. */
  content: RegExp;
  /** The result is meant for the person themselves, not for someone else. */
  forThePerson?: RegExp;
}) {
  const command = new RegExp(`^${FILLER}${verb}\\b`);
  /** "Can you reply…", "pode responder…", "puedes enviar…", "I want you to send…", "quero que voce responda…". */
  const polite = new RegExp(
    `\\b(?:(?:can|could|would|will) you|(?:i(?:'d| would)? (?:want|need|like)|i'd like) you to|` +
      `pode|poderia|consegue|voce pode|quero que|preciso que|` +
      `puedes|podrias|puede|quiero que|necesito que)(?: voce| please| por favor)*[ ,]*${verb}\\b`,
  );
  return (personText: string): boolean => {
    for (const raw of strip(personText).split(/(?<=[.!?\n])\s+|\n+/)) {
      const sentence = raw.trim();
      if (!sentence) continue;
      const head = sentence.split(content)[0] ?? sentence;
      if (notNow.test(head) || forThePerson?.test(head)) continue;
      if (polite.test(head) && !QUESTION_START.test(sentence)) return true;
      if (sentence.endsWith("?")) continue;
      for (const clause of sentence.split(CLAUSE_SPLIT))
        if (command.test(clause.trim())) return true;
    }
    return false;
  };
}
