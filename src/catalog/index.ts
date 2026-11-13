import { COUNTRIES } from "./countries.js";
import { TITLES } from "../titles.js";
import { slugify } from "../titles.js";
import { CATEGORIES } from "./titles.js";

export { COUNTRIES, TITLES, CATEGORIES };
export const countryList = () => COUNTRIES.map((c) => ({ code: c.code, name: c.name, slug: c.slug, currency: c.currency, cities: c.cities.length, popularCities: c.cities.filter((x) => !x.minor).length }));
export const cityList = (cc: string) => COUNTRIES.find((c) => c.code === cc)?.cities.map((c) => ({ name: c.name, slug: slugify(c.name), region: c.region, popular: !c.minor }));

/** title x city combinations for a country (the pages your sitemap lists). Popular cities first. */
export function combos(cc: string, includeMinor = false) {
  const c = COUNTRIES.find((x) => x.code === cc);
  if (!c) return [];
  const cities = c.cities.filter((x) => includeMinor || !x.minor);
  return cities.flatMap((city) => TITLES.map((t) => ({ title: t.name, titleSlug: t.slug, category: t.category, city: city.name, citySlug: slugify(city.name), countryCode: c.code, countrySlug: c.slug })));
}
export { SKILLS } from "./skills.js";
