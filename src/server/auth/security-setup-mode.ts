// Dockerfile hardcodes NODE_ENV=production for every deploy (prod and PR previews), so this can
// only ever be true for a local `pnpm dev`/`next start` run, never a deployed environment.
export function isSecuritySetupOptionalInDev() {
  return (
    process.env.NODE_ENV !== "production" && process.env.AUTH_SECURITY_SETUP_MODE === "optional"
  );
}
