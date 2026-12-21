export type SecuritySettingsActionState = {
  status: "success" | "error";
  message: string;
};

export type MemberPreferenceActionState =
  | {
      status: "idle";
      message: "";
    }
  | {
      status: "success" | "error";
      message: string;
    };

export type NotificationSettingsActionState = MemberPreferenceActionState;

export type PayrollSettingsActionState =
  | { status: "idle"; message: "" }
  | {
      status: "success" | "error";
      message: string;
      /** The setting the error is about, so the form can mark it. */
      field?:
        | "employerName"
        | "workplace"
        | "accountantEmails"
        | "ccEmails"
        | "language"
        | "subjectTemplate"
        | "bodyTemplate"
        | "sickNoteSubjectTemplate"
        | "sickNoteBodyTemplate"
        | "sickNoteAttachmentMode";
    };

export type RenamePasskeyActionInput = {
  passkeyId: string;
  name: string;
};

export type DeletePasskeyActionInput = {
  passkeyId: string;
};

export type DisconnectConnectedAppActionInput = {
  /** The OAuth `client_id` of the connected app: a CIMD URL, or an opaque registered id. */
  clientId: string;
};
