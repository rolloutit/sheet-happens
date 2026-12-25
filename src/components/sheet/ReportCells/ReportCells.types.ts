export type ReportProjectProps = {
  projectName: string;
  projectColorToken: string;
  billingType?: "HOURLY" | "FIXED_FEE";
  isInternal?: boolean;
};

export type ReportFigureProps = {
  children: string;
  tone?: "default" | "muted" | "warning" | "danger";
};
