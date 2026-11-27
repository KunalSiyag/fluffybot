// A bot's cloud computer, and every snapshot of it, keeps the image it was launched from (GMI Sandbox API v2), so one
// launched from an older image has these commands and folders only under LEGACY_SANDBOX_NAME.
import { PRODUCT_ID } from "../shared/brand.ts";
import { LEGACY_SANDBOX_NAME } from "../shared/legacy-names.ts";

/** Shell that prints the path of the computer's `fluffybot-<name>` command, or of its earlier name; nothing when it has neither. */
export function sandboxCommand(name: string): string {
  return `$(command -v ${PRODUCT_ID}-${name} || command -v ${LEGACY_SANDBOX_NAME}-${name} || true)`;
}

/** Shell that prints the computer's own folder under `parent` (/var/lib, /var/log): the current one, else its earlier name. */
export function sandboxFolder(parent: string): string {
  return `$(if [ -d ${parent}/${PRODUCT_ID} ]; then echo ${parent}/${PRODUCT_ID}; else echo ${parent}/${LEGACY_SANDBOX_NAME}; fi)`;
}

/** A configured command that is a path to `fluffybot-<name>`, run from the same folder under its earlier name on a computer that lacks it. */
export function withLegacySandboxCommand(command: string): string {
  const match = new RegExp(`^(/[\\w./-]*/)${PRODUCT_ID}-([a-z0-9-]+)$`).exec(command.trim());
  if (!match) return command;
  return `c=${match[0]}; [ -x "$c" ] || c=${match[1]}${LEGACY_SANDBOX_NAME}-${match[2]}; "$c"`;
}
