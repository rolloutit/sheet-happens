export type ClientBillingActionState = {
  status: "success" | "error";
  message: string;
  /** Where in the form the message belongs, when it is about one of the amounts. */
  section?: "internal" | "client" | "salary";
};

/** An action that reads. The page has no error boundary around a dialog, so a refusal is a value. */
export type ClientBillingReadState<T> =
  { status: "success"; data: T } | { status: "error"; message: string };

export type ProjectFeeActionInput = {
  projectId: string;
  feeDate: string;
  amount: string;
  currencyCode: string;
  note: string;
};
