import type {
  ContractContent,
  ContractFieldKey,
  ContractKind,
  ContractLanguage,
  ContractValues,
} from "@/src/lib/contracts";

export type ContractSheetProps = {
  kind: ContractKind;
  content: ContractContent;
  values: ContractValues;
  /** The language of the document, which is not the language of the app. */
  language: ContractLanguage;
  readOnly?: boolean;
  onChange?: (content: ContractContent) => void;
  /** Somebody clicked a missing detail. */
  onGapClick?: (field: ContractFieldKey) => void;
};
