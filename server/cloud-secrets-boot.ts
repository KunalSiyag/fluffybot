// Must be imported before any module that can start a process: on a Cloud home the secret pipe is read and closed first,
// so no process the server starts can inherit it.
import { takeCloudSecrets } from "./cloud-secrets.ts";

export const BOOT_CLOUD_SECRETS: Readonly<Record<string, string>> = takeCloudSecrets();
