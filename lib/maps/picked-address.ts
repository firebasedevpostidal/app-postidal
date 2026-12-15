import {
  areCountryValuesEquivalent,
  countryCodeForValue,
  countryNameForCode,
  isCountryAllowed,
} from "@/lib/intl/country-availability";
import { STATES } from "@/lib/intl/country-options";
import type { PlaceView } from "./endpoints";

/**
 * A suggested address as an address form takes it. A part the provider did not
 * name is "", so nothing of the previous address stays beside the new street.
 * Spread it over the form's own values.
 */
export interface PickedAddress {
  street: string;
  city: string;
  state: string;
  postalCode: string;
  /** The country's name, as address forms store it. */
  country: string;
}

const firstPart = (label: string) => label.split(",")[0].trim();

const regionKey = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+(division|state|province)$/, "")
    .trim();

/** The region in the spelling the store's region list uses, which shipping zones match on. */
function listedRegion(code: string | undefined, value: string): { known: boolean; label: string } {
  const regions = (code && STATES[code]) || [];
  if (!regions.length) return { known: false, label: value };
  const key = regionKey(value);
  const match = regions.find((region) => regionKey(region.label) === key || region.value.toLowerCase() === key);
  // One the list does not have is left for the person to choose.
  return { known: Boolean(match), label: match?.label ?? "" };
}

/** The street line: the house number in the order the country writes it, and never lost. */
function streetLine(place: PlaceView, typed: string, pickedLabel: string): string {
  const street = place.street?.trim() ?? "";
  if (!street) return firstPart(pickedLabel);
  const [number, ...route] = street.split(" ");
  if (/^\d/.test(number) && route.length) {
    const local = `${route.join(" ")} ${number}`;
    return firstPart(place.label) === local ? local : street;
  }
  // The provider knows the road but not the house: keep the number typed.
  const typedNumber = typed.trim().match(/^\d+[\w/-]*(?=\s)/)?.[0];
  return typedNumber && !street.startsWith(typedNumber) ? `${typedNumber} ${street}` : street;
}

export type PickedResult =
  | { ok: true; address: PickedAddress }
  /** The address is somewhere this form cannot take; `where` names it. */
  | { ok: false; where: string };

export function pickedAddress(input: {
  place: PlaceView;
  /** What was in the field when the suggestion was chosen. */
  typed: string;
  pickedLabel: string;
  /** The form's country, as a name or a code; empty when none is chosen. */
  country: string;
  countryAvailability: unknown;
  /** Set when the form cannot change its country and region. */
  lockedRegion?: string;
}): PickedResult {
  const { place, country } = input;
  const locked = input.lockedRegion !== undefined;
  const placeCountry = countryNameForCode(place.country) ?? place.country ?? "";
  const sameCountry = !placeCountry || areCountryValuesEquivalent(placeCountry, country);
  if (!sameCountry && (locked ? Boolean(country) : !isCountryAllowed(placeCountry, input.countryAvailability))) {
    return { ok: false, where: placeCountry };
  }

  const code = countryCodeForValue(placeCountry || country);
  const region = listedRegion(code, place.state?.trim() ?? "");
  if (locked && region.known && input.lockedRegion) {
    const expected = listedRegion(code, input.lockedRegion);
    if (expected.known && expected.label !== region.label) return { ok: false, where: region.label };
  }

  return {
    ok: true,
    address: {
      street: streetLine(place, input.typed, input.pickedLabel),
      city: place.city?.trim() ?? "",
      state: region.label,
      postalCode: place.postalCode?.trim() ?? "",
      country: sameCountry ? country || placeCountry : placeCountry,
    },
  };
}
