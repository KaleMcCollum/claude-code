"use client";

import { BUSINESS_LABELS, BUSINESS_TAGS, type BusinessTag } from "@/lib/business";
import { Choices } from "./Field";

type Props = {
  /** A name no other group on the page has (from `useId`). */
  name: string;
  /** "" stands for no tag. */
  value: BusinessTag | "";
  onChange: (next: BusinessTag | "") => void;
  /**
   * Quotes and payments must say which business they belong to: "None" is
   * then not offered, and nothing is chosen until the person chooses.
   */
  required?: boolean;
};

const TAGGED = BUSINESS_TAGS.map((tag) => ({ value: tag, text: BUSINESS_LABELS[tag] }));
const WITH_NONE: { value: BusinessTag | ""; text: string }[] = [{ value: "", text: "None" }, ...TAGGED];

/** Which business a record belongs to: None, Garden Center, Coffee Shop or Both. */
export function BusinessChoice({ name, value, onChange, required = false }: Props) {
  return (
    <Choices legend="Business" name={name} choices={required ? TAGGED : WITH_NONE} value={value} onChange={onChange} />
  );
}
