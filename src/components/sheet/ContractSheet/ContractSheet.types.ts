import type {
  ContractContent,
  ContractLanguage,
  ContractValues,
  OrderFieldKey,
} from "@/src/lib/contracts";

export type ContractSheetProps = {
  content: ContractContent;
  values: ContractValues;
  /** The language of the document, which is not the language of the app. */
  language: ContractLanguage;
  readOnly?: boolean;
  onChange?: (content: ContractContent) => void;
  /** Somebody clicked a missing detail. */
  onGapClick?: (field: OrderFieldKey) => void;
};
