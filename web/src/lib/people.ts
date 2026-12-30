/** The same order of people on every page: yourself first, then as set in Settings. */
export function comparePeople(myId?: string) {
  return (a: { id: string; name: string; sortOrder: number }, b: { id: string; name: string; sortOrder: number }) =>
    Number(b.id === myId) - Number(a.id === myId) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);
}

/** Age on a calendar day (YYYY-MM-DD), so every screen agrees on birthdays. */
export function ageOn(birthday: string | undefined, today: string) {
  if (!birthday || !/^\d{4}-\d{2}-\d{2}/.test(birthday)) return null;
  const age = Number(today.slice(0, 4)) - Number(birthday.slice(0, 4)) - (today.slice(5) < birthday.slice(5, 10) ? 1 : 0);
  return age >= 0 ? age : null;
}
