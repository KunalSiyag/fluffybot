// Runs first in the main process, before anything reads settings or the settings folder: old setting names, the
// settings folder an earlier name of the app left, and the OS key-store entry its keys are sealed under.
import { app, dialog } from "electron";
import fs from "node:fs";
import path from "node:path";
import { adoptLegacyEnv, PRODUCT_NAME } from "./brand.generated.mjs";
import { LEGACY_DESKTOP_APP_NAMES } from "./legacy-names.generated.mjs";
import { carryUserData, keyStoreName, UserDataInUseError } from "./user-data-carry.mjs";

adoptLegacyEnv(process.env);

const userData = app.getPath("userData");
if (userData === path.join(app.getPath("appData"), PRODUCT_NAME)) {
  try {
    const from = carryUserData({ appData: app.getPath("appData"), name: PRODUCT_NAME, legacyNames: LEGACY_DESKTOP_APP_NAMES });
    if (from) console.log(`[desktop] copied the settings of ${from} to ${userData}`);
  } catch (error) {
    // Nothing may create the real settings folder first, or the copy would never be made; Linux shows no dialog before ready.
    const waiting = path.join(app.getPath("temp"), `${PRODUCT_NAME}-waiting-${process.pid}`);
    app.setPath("userData", waiting);
    app.whenReady().then(() => {
      dialog.showErrorBox(
        error instanceof UserDataInUseError ? `Quit ${PRODUCT_NAME}'s earlier version first` : `${PRODUCT_NAME} could not start`,
        error instanceof UserDataInUseError
          ? `${error.message} Quit it, then open ${PRODUCT_NAME} again: it takes over that app's settings, keys and data.`
          : `${PRODUCT_NAME} could not copy its earlier version's settings (${error?.message ?? error}). Nothing was changed.`,
      );
      fs.rmSync(waiting, { recursive: true, force: true });
      process.exit(1);
    });
  }
}

/**
 * Electron 43.7 on Linux seals safeStorage data with a key libsecret files under the app's name (KWallet and macOS's
 * Keychain also name their entry after it), read from that name while the app starts up. Starting under the name the
 * keys were sealed with, and taking the product's name back once ready, keeps them readable.
 */
const sealedUnder = process.platform === "win32" ? null : keyStoreName(userData);
if (sealedUnder && sealedUnder !== PRODUCT_NAME) {
  app.setName(sealedUnder);
  app.setPath("userData", userData);
  app.whenReady().then(() => app.setName(PRODUCT_NAME));
}

/** The earlier name this folder's keys are sealed under, or null. */
export const carriedKeyStoreName = sealedUnder && sealedUnder !== PRODUCT_NAME ? sealedUnder : null;
