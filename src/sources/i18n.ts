// Role words in the local language, so "developer" also finds "разработчик" (hh.ru) and "Entwickler" (Germany).
const RU: Record<string, string> = { developer: "разработчик", engineer: "инженер", designer: "дизайнер", manager: "менеджер", analyst: "аналитик", accountant: "бухгалтер", teacher: "учитель", nurse: "медсестра", driver: "водитель", recruiter: "рекрутер", sales: "продажи", marketing: "маркетолог", lawyer: "юрист", doctor: "врач", tester: "тестировщик", administrator: "администратор", consultant: "консультант", architect: "архитектор", writer: "копирайтер", chef: "повар", support: "поддержка", executive: "специалист", specialist: "специалист", assistant: "ассистент" };
const DE: Record<string, string> = { developer: "entwickler", engineer: "ingenieur", designer: "designer", manager: "manager", analyst: "analyst", accountant: "buchhalter", teacher: "lehrer", nurse: "pflegekraft", driver: "fahrer", recruiter: "recruiter", sales: "vertrieb", marketing: "marketing", lawyer: "rechtsanwalt", doctor: "arzt", tester: "tester", administrator: "administrator", consultant: "berater", architect: "architekt", chef: "koch", support: "support", assistant: "assistent" };
export function localize(q: string, lang: "ru" | "de"): string | undefined {
  const dict = lang === "ru" ? RU : DE;
  let changed = false;
  const out = q.split(/\s+/).map((w) => { const t = dict[w.toLowerCase()]; if (t) changed = true; return t ?? w; }).join(" ");
  return changed ? out : undefined;
}
