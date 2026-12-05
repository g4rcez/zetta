export const people = {
  card: {
    label: "Profile of {{name}}",
    loadError: "Could not load this profile.",
    empty: "Nothing more written yet.",
  },
  department: "Department",
  about: "About",
  contact: "Contact",
  page: {
    title: "People",
    intro:
      "Who is in this installation, and what they do. Write your own lines in <preferences>Preferences</preferences>.",
    find: "Find a person",
    search: "Search",
    searchPlaceholder: "name, job title or department",
    loadError: "Could not load the people.",
    noMatch: "No one matches that search.",
    nobody: "No one has joined yet.",
  },
} as const;
