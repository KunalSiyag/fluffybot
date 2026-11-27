export const CLI_NAME = "fluffybot";

/** How a person gets the command onto their PATH. FluffyBot is not on a package registry: it installs from a package file
 * built from the source (scripts/build-npm-package.mjs). */
export const INSTALL_HINT = "build the package with `node scripts/build-npm-package.mjs` and install the folder it prints with `npm install -g`";
