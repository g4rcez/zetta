export const historyImport = {
  section: {
    title: "Chat history",
    description:
      "Bring the chats you had with another assistant into Zetta, as chats with one of your bots.",
    open: "Import chat history",
  },
  page: {
    title: "Import chat history",
    intro:
      "Upload the export file from your other assistant. Each conversation in it becomes a chat with the bot you pick, with its title, its messages and its dates.",
    preferences: "Preferences",
    breadcrumb: "Breadcrumb",
  },
  form: {
    label: "Import chat history",
    bot: "Bot that receives the chats",
    botPlaceholder: "Pick a bot",
    file: "Export file",
    fileIdle: "Drop the export file here, or click to choose it (.zip or conversations.json).",
    fileHelp:
      "Only the conversations are read. Pictures, files and what the other assistant remembered about you are not imported.",
    again: "You can import the same file again: chats that are already here are not added twice.",
    submit: "Import",
    importing: "Importing…",
    importingPart: "Importing part {{part}} of {{of}}…",
    chooseBot: "Pick the bot that receives the chats.",
    chooseFile: "Choose the export file first.",
  },
  result: {
    title: "Import finished",
    imported: "Chats imported",
    alreadyThere: "Already here",
    skipped: "Chats skipped",
    messages: "Messages imported",
    messagesSkipped: "Messages left out",
    skippedHelp:
      "A chat is skipped when it has no text, is not a conversation, or is over a limit. A message is left out when it is too long or the chat has too many.",
    openChats: "Open the chats with this bot",
  },
  error: {
    unreadable: "This archive could not be opened. It may be damaged or protected.",
    noConversationsFile: "This archive has no conversations file.",
    notJson: "The conversations file could not be read.",
    unknownFormat: "This file is not a chat history export Zetta can read.",
    tooLarge: "This file is too big to import.",
    emptyFile: "This file is empty.",
    botUnavailable: "That bot is no longer available.",
  },
} as const;
