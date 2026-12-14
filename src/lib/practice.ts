/** Food bank IDs of the fictional practice families (scripts/practice-data.ts). */
export const isPracticeId = (id: string | null | undefined) =>
  /^PRACTICE-/i.test(id?.trim() ?? "");
