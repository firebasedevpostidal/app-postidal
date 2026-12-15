"use client";

import { useEffect, useId, useRef, useState } from "react";
import { MapPin } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import { countryCodeForValue } from "@/lib/intl/country-availability";
import type { PlaceView } from "@/lib/maps/endpoints";
import { pickedAddress, type PickedAddress } from "@/lib/maps/picked-address";
import { cn } from "@/lib/utils";
import { useAppSettings } from "@/providers/app-settings-provider";

const MIN_QUERY = 3;
const TYPING_PAUSE_MS = 300;

type AddressAutocompleteInputProps = Omit<React.ComponentProps<typeof Input>, "value"> & {
  value: string;
  /** The country the form has chosen (name or code): suggestions stay inside it. */
  country: string;
  /** The form's region, when its country and region cannot change. */
  lockedRegion?: string;
  /** A suggestion was chosen: write its parts into the form, the street included. */
  onPickAddress: (address: PickedAddress) => void;
};

/**
 * A street field that suggests addresses as someone types, and fills the rest
 * of the form from the one they choose (Settings → Maps → Address
 * suggestions). It renders the plain `Input` and nothing around it, so it fits
 * wherever an `Input` did, floating labels included.
 *
 * Suggestions only ever help: with them off, out of quota or failing, this is
 * an ordinary text field, and an address the provider does not know can always
 * be typed.
 */
export function AddressAutocompleteInput({
  value,
  country,
  lockedRegion,
  onPickAddress,
  onChange,
  onKeyDown,
  onBlur,
  ref,
  ...inputProps
}: AddressAutocompleteInputProps) {
  const tf = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { addressSuggestions, countryAvailability } = useAppSettings();
  const listId = useId();
  const [items, setItems] = useState<PlaceView[]>([]);
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<AbortController | null>(null);
  // One per address: the provider bills its searches and lookup together.
  const session = useRef<string | undefined>(undefined);

  const hide = () => {
    setItems([]);
    setActive(-1);
  };
  const stop = () => {
    clearTimeout(timer.current);
    pending.current?.abort();
    pending.current = null;
  };
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      pending.current?.abort();
    },
    [],
  );

  const search = async (query: string) => {
    const request = new AbortController();
    pending.current = request;
    // Absent on a page served without https.
    session.current ??= globalThis.crypto?.randomUUID?.();
    try {
      const found = await apiClient.get<{ items: PlaceView[] }>("/api/maps/search", {
        query: { q: query, country: countryCodeForValue(country), locale, session: session.current },
        signal: request.signal,
      });
      if (request.signal.aborted || document.activeElement !== inputRef.current) return;
      setItems(found.items);
      setActive(-1);
    } catch {
      if (!request.signal.aborted) hide();
    }
  };

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    onChange?.(event);
    if (!addressSuggestions) return;
    stop();
    // The browser filling in a saved address is not someone typing.
    const typedBy = (event.nativeEvent as InputEvent).inputType;
    const query = event.target.value.trim().slice(0, 200);
    if (!typedBy || typedBy === "insertReplacementText" || query.length < MIN_QUERY) {
      hide();
      return;
    }
    timer.current = setTimeout(() => void search(query), TYPING_PAUSE_MS);
  };

  const pick = async (item: PlaceView) => {
    stop();
    hide();
    const request = new AbortController();
    pending.current = request;
    let place: PlaceView | undefined;
    try {
      const found = await apiClient.get<{ place?: PlaceView }>("/api/maps/place", {
        query: { id: item.id, locale, session: session.current },
        signal: request.signal,
      });
      place = found.place;
    } catch {
      place = undefined;
    }
    // Typing went on, or the form closed, while the address was looked up.
    if (request.signal.aborted) return;
    session.current = undefined;
    if (!place) {
      toast.error(
        tf("common.addressSuggestions.failed", "That address could not be loaded. Please type it in."),
      );
      return;
    }
    const result = pickedAddress({
      place,
      typed: value,
      pickedLabel: item.label,
      country,
      countryAvailability,
      lockedRegion,
    });
    if (result.ok) {
      onPickAddress(result.address);
      return;
    }
    toast.error(
      tf("common.addressSuggestions.notAccepted", "An address in {place} can’t be used here.", {
        place: result.where,
      }),
    );
  };

  const open = items.length > 0;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (!open || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => (current + 1) % items.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => (current <= 0 ? items.length - 1 : current - 1));
    } else if (event.key === "Enter" && items[active]) {
      // Chooses the address instead of submitting the form.
      event.preventDefault();
      void pick(items[active]);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        stop();
        hide();
      }}
    >
      <PopoverAnchor asChild>
        <Input
          {...inputProps}
          {...(addressSuggestions
            ? {
                role: "combobox",
                "aria-autocomplete": "list" as const,
                "aria-expanded": open,
                "aria-controls": open ? listId : undefined,
                "aria-activedescendant": open && active >= 0 ? `${listId}-${active}` : undefined,
              }
            : {})}
          ref={(node) => {
            inputRef.current = node;
            if (typeof ref === "function") ref(node);
            else if (ref) ref.current = node;
          }}
          value={value}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onBlur={(event) => {
            onBlur?.(event);
            // A lookup under way (a suggestion was just chosen) goes on.
            clearTimeout(timer.current);
            hide();
          }}
        />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] min-w-64 p-1"
        // The field keeps the focus: typing goes on while the list is open.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (inputRef.current?.contains(event.target as Node)) event.preventDefault();
        }}
      >
        <div
          id={listId}
          role="listbox"
          aria-label={tf("common.addressSuggestions.label", "Address suggestions")}
        >
          {items.map((item, index) => (
            <div
              key={item.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              // Before the field's blur, which would close the list first.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => void pick(item)}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-md px-2 py-2.5 text-sm",
                index === active && "bg-accent text-accent-foreground",
              )}
            >
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 break-words">{item.label}</span>
            </div>
          ))}
        </div>
        {/* Google requires its name beside suggestions shown without a map. */}
        <p className="px-2 py-1 text-right text-xs text-muted-foreground" translate="no">
          Google Maps
        </p>
      </PopoverContent>
    </Popover>
  );
}
